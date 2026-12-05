import { request, getBaseUrl, encodeQueryToken, getValidAccessToken } from './client'
import { getAccessToken } from './authStore'
import { chooseMediaServer, selectServer, websocketBase } from './endpoints'
import { tlog } from '../utils/timingsLog'

// GET /v1/config/frontend/supported_streams
// Все плееры одного хоста используют один запрос и общий интервал повтора.
const STREAM_FORMATS_TTL_MS = 30_000
const STREAM_FORMATS_RETRY_MIN_MS = 4_000
const STREAM_FORMATS_RETRY_MAX_MS = 60_000
const streamFormatsByHost = new Map()

export async function getSupportedStreams({ refresh = false } = {}) {
  const host = getBaseUrl()
  let entry = streamFormatsByHost.get(host)
  if (!entry) {
    entry = { formats: null, error: null, pending: null, updatedAt: 0, retryAt: 0, failures: 0 }
    streamFormatsByHost.set(host, entry)
  }
  if (entry.pending) return entry.pending
  const now = Date.now()
  if (entry.error && now < entry.retryAt) throw entry.error
  if (entry.formats && now - entry.updatedAt < (refresh ? 1000 : STREAM_FORMATS_TTL_MS)) return entry.formats

  entry.pending = request('/config/frontend/supported_streams', { auth: false, base: host })
    .then((data) => {
      entry.formats = Array.isArray(data?.streams) ? data.streams : []
      entry.updatedAt = Date.now()
      entry.error = null
      entry.failures = 0
      return entry.formats
    })
    .catch((error) => {
      entry.error = error
      entry.formats = null
      const delay = Math.min(STREAM_FORMATS_RETRY_MAX_MS, STREAM_FORMATS_RETRY_MIN_MS * 2 ** entry.failures)
      entry.failures += 1
      entry.retryAt = Date.now() + Math.max(delay, (error?.retryAfter || 0) * 1000)
      throw error
    })
    .finally(() => { entry.pending = null })
  return entry.pending
}

export function getSupportedStreamsRetryDelay() {
  return Math.max(1000, (streamFormatsByHost.get(getBaseUrl())?.retryAt || 0) - Date.now())
}

function hlsUrl(camId, resource, token, query = {}, base = getBaseUrl()) {
  const params = new URLSearchParams(query)
  if (token) params.set('token', encodeQueryToken(token))
  const qs = params.toString()
  return `${base}/cams/${camId}/hls/${resource}${qs ? `?${qs}` : ''}`
}

export function hlsPlaylistUrl(camId, token = null, base) {
  return hlsUrl(camId, 'playlist.m3u8', token || getAccessToken(), {}, base)
}

export function hlsSegmentUrl(camId, segment, token = null, base) {
  return hlsUrl(camId, encodeURIComponent(segment), token || getAccessToken(), {}, base)
}

function archiveQuery({ start, duration }) {
  const validStart = Number.isSafeInteger(start) && start > 0
  const validDuration = Number.isSafeInteger(duration) && duration >= 1 && duration <= 86400
  if (!validStart || !validDuration) throw new RangeError('HLS archive requires Unix start and duration of 1–86400 seconds')
  return { start, duration }
}

// Cloud archive accepts only a session token, never a public share token.
export function hlsArchivePlaylistUrl(camId, range, base) {
  return hlsUrl(camId, 'archive/playlist.m3u8', getAccessToken(), archiveQuery(range), base)
}

export function hlsArchiveResourceUrl(camId, key, range, base) {
  return hlsUrl(camId, `archive/resource/${encodeURIComponent(key)}`, getAccessToken(), archiveQuery(range), base)
}

// Построить WebSocket URL для WebRTC (токен — как есть, без dash-encoding)
export function webrtcWsUrl(camId, token = null, base = selectServer('websocket')?.address) {
  if (!base) throw new Error('Нет доступного сервера WebSocket')
  const accessToken = token || getAccessToken()
  if (!accessToken) throw new Error('WebRTC требует токен сессии или share:stream')
  const params = new URLSearchParams({ token: accessToken })
  return `${websocketBase(base)}/cams/${camId}/webrtc?${params.toString()}`
}

// Запасной вариант, если GET /webrtc/ice недоступен: только STUN, без TURN.
const FALLBACK_ICE_SERVERS = [{ urls: 'stun:turn.qpda.ru:3478' }]

const ICE_DEFAULT_TTL_SECONDS = 3600 // учётные данные TURN живут час
const ICE_REFRESH_MARGIN_MS = 5 * 60 * 1000 // обновляем заранее, не дожидаясь истечения

const iceCache = new Map() // ключ токена → { servers, refreshAt }
const icePending = new Map() // ключ токена → Promise (одновременные плееры делят один запрос)

export function getIceConfig(token = null, base) {
  return request('/webrtc/ice', { bearer: token, base }).then(data => data.ice)
}

// GET /v1/webrtc/ice → data.ice.ice_servers (STUN + TURN с username/credential).
// Подходит access-токен или share-токен типа stream (Authorization: Bearer).
// Без token берётся текущий access-токен. При любой ошибке возвращается STUN-fallback.
export async function getIceServers(token = null, host = chooseMediaServer()) {
  const session = token || await getValidAccessToken()
  if (!session) return FALLBACK_ICE_SERVERS
  const key = JSON.stringify([host, session])
  const now = Date.now()
  for (const [id, entry] of iceCache) {
    if (entry.refreshAt <= now) iceCache.delete(id)
  }
  const cached = iceCache.get(key)
  if (cached) {
    tlog('кэш приложения', 'ICE-серверы: попадание', 'источник: кэш приложения (память)')
    return cached.servers
  }

  if (icePending.has(key)) tlog('кэш приложения', 'ICE-серверы: shared in-flight')
  else tlog('кэш приложения', 'ICE-серверы: промах, запрос к серверу')
  if (!icePending.has(key)) {
    const p = getIceConfig(session, host)
      .then((ice) => {
        const servers = ice?.ice_servers
        if (!Array.isArray(servers) || servers.length === 0) throw new Error('empty ice_servers')
        const ttl = Number(ice.ttl) > 0 ? Number(ice.ttl) : ICE_DEFAULT_TTL_SECONDS
        const margin = Math.min(ICE_REFRESH_MARGIN_MS, ttl * 500)
        if (token || getAccessToken() === session) {
          if (iceCache.size >= 32) iceCache.delete(iceCache.keys().next().value)
          iceCache.set(key, { servers, refreshAt: Date.now() + ttl * 1000 - margin })
        }
        return servers
      })
      .catch((e) => {
        console.warn('[webrtc] не удалось получить ICE-серверы, используем STUN:', e.message)
        return FALLBACK_ICE_SERVERS
      })
      .finally(() => icePending.delete(key))
    icePending.set(key, p)
  }
  return icePending.get(key)
}
