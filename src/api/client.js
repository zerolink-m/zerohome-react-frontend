import { getAccessToken, getLegacyToken, setBearer, clear, ACCESS_STAGE_COUNT, getExchange, setExchange } from './authStore'
import { CODES, isSessionDead, isRateLimited, isSuccess } from './codes'
import { trackRequest } from './netStore'
import { getPWAHeader } from '../utils/pwa'
import { tracedFetch, getActiveTrace } from '../utils/webrtcDebug'
import { timedFetch } from '../utils/timingsLog'

// fetch с логом таймингов (VITE_TIMINGS_LOGGING) поверх WebRTC-трассы; выключено — обычный fetch.
const apiFetch = (url, opts) => timedFetch(url, opts, tracedFetch)

import { confirmRead, getBaseUrl, hasAvailableServer, markServerFailed, recoverHttpPool, reportImageFailure, reportNetworkFailure, selectServer, servers, serverSettings } from './endpoints'
import { queuePhoto, queueSnapshot } from './imageQueue'
export { getBaseUrl }

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function abortReason(signal) {
  return signal.reason === undefined ? new DOMException('HTTP request aborted', 'AbortError') : signal.reason
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal)
}

async function parseEnvelope(response) {
  const json = await response.json().catch(() => null)
  return json && typeof json.code === 'string' && /^\d{3}$/.test(json.code) ? json : null
}

async function readHostResponse(url, init, expectJson, expectImage) {
  const res = await apiFetch(url, init)
  throwIfAborted(init.signal)
  const photo = !expectJson && /\/motion_events\/[^/]+\/photo(?:\?|$)/.test(url)
  const imageStatus = res.status === 200 || (photo && init.headers.Range != null && res.status === 206)
  const binary = !expectJson && res.ok && ((!expectImage && !photo) || (imageStatus && /^image\//i.test(res.headers.get('Content-Type') || '')))
  const blob = binary ? await res.blob() : null
  const json = binary ? null : await parseEnvelope(res)
  return { res, json, blob }
}

async function fetchHostAttempt(url, init, expectJson, expectImage, deadline, budgetError) {
  const { signal } = init
  throwIfAborted(signal)
  const controller = new AbortController()
  const timeoutError = () => budgetError ?? new DOMException('HTTP request timed out', 'TimeoutError')
  const remaining = deadline - performance.now()
  if (remaining <= 0) throw timeoutError()
  let interrupt
  // Race the entire attempt, including body parsing, so even a body reader that does not observe
  // the fetch abort cannot hold up failover or extend the total budget.
  const interrupted = new Promise((_, reject) => {
    interrupt = error => {
      reject(error)
      controller.abort(error)
    }
  })
  const abort = () => interrupt(abortReason(signal))
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => interrupt(timeoutError()), Math.ceil(remaining))
  try {
    const result = await Promise.race([
      readHostResponse(url, { ...init, signal: controller.signal }, expectJson, expectImage),
      interrupted,
    ])
    throwIfAborted(signal)
    // Check the deadline even if parsing blocked the event loop before the timer could fire.
    if (performance.now() >= deadline) {
      const error = timeoutError()
      interrupt(error)
      throw error
    }
    return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// A cancelled waiter must not cancel the shared credential-free health round.
async function waitForPool(signal, deadline) {
  let timer, cancel
  try {
    const interrupted = new Promise((_, reject) => {
      cancel = () => reject(abortReason(signal))
      signal?.addEventListener('abort', cancel, { once: true })
      if (Number.isFinite(deadline)) timer = setTimeout(() => reject(new DOMException('HTTP total budget exhausted', 'TimeoutError')), Math.max(0, deadline - performance.now()))
    })
    await Promise.race([recoverHttpPool(), interrupted])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

// A server hint pins an operation to that HTTP endpoint (e.g. configuration fetched for a media attempt).
async function hostFetch(path, init, { expectJson = true, expectImage = false, base } = {}) {
  const { enabled, requestTimeoutMs, totalTimeoutMs, maxAttempts } = serverSettings.failover
  const method = (init.method || 'GET').toUpperCase()
  const slowEndpoint = /^\/(?:auth\/|cams\/[^/]+\/snapshot(?:\?|$)|motion_events\/[^/]+\/photo(?:\?|$))/.test(path)
  const attemptMs = slowEndpoint ? Math.max(requestTimeoutMs, 12_000) : requestTimeoutMs
  const lane = expectJson ? 'default' : 'image'
  const readPath = expectJson && !base && method === 'GET' ? path : undefined
  function reportFailure() {
    if (!expectJson) reportImageFailure()
    else if (!base) reportNetworkFailure(readPath)
  }
  const limit = enabled && SAFE_METHODS.has(method) && !base ? (maxAttempts ?? Infinity) : 1
  const deadline = totalTimeoutMs == null ? Infinity : performance.now() + totalTimeoutMs
  const attempted = new Set()
  let lastResponse, lastError
  if (base && !servers.some(server => server.address === base && server.supported.includes('http'))) {
    throw new Error('HTTP server is not configured in SERVERS')
  }
  throwIfAborted(init.signal)
  if (globalThis.window?.navigator?.onLine === false) {
    reportNetworkFailure(readPath)
    throw new Error('Offline')
  }
  if (!base && !hasAvailableServer('http')) await waitForPool(init.signal, deadline)
  while (attempted.size < limit) {
    throwIfAborted(init.signal)
    if (performance.now() >= deadline) break
    const address = base || selectServer('http', { exclude: attempted, lane })?.address
    if (!address || attempted.has(address)) break
    const started = performance.now()
    if (started >= deadline) break
    attempted.add(address)
    const hostDeadline = started + attemptMs
    const budgetError = deadline < hostDeadline ? new DOMException('HTTP total budget exhausted', 'TimeoutError') : null
    try {
      const { res, json, blob } = await fetchHostAttempt(`${address}${path}`, init, expectJson, expectImage, Math.min(hostDeadline, deadline), budgetError)
      throwIfAborted(init.signal)
      if (readPath && res.ok && json && isSuccess(json.code)) confirmRead(readPath)
      // A valid API rejection (including a CursedAPI 502) must not be retried on another host.
      if (res.status === 429 || blob?.size || (json && (expectJson || !res.ok || !isSuccess(json.code)))) return { res, json, blob }
      lastResponse = { res, json: null, blob: null }
    } catch (error) {
      throwIfAborted(init.signal)
      // Running out of shared budget before this host's own timeout says nothing about its health.
      if (budgetError && error === budgetError) {
        reportFailure()
        throw error
      }
      lastError = error
    }
    // Neither images nor pinned media metadata are evidence of an API outage.
    if (expectJson && !base) markServerFailed(address, 'http')
    if (globalThis.window?.navigator?.onLine === false) break
  }
  if (attempted.size) reportFailure()
  if (lastResponse) return lastResponse
  throw lastError ?? new Error('No available HTTP server in SERVERS')
}

export class ApiError extends Error {
  constructor(code, message, httpStatus, retryAfter, details, data, metadata) {
    super(message || 'Ошибка запроса')
    this.code = code
    this.httpStatus = httpStatus
    this.retryAfter = retryAfter
    this.details = details ?? null
    this.data = data ?? null
    this.metadata = metadata ?? null
  }
}

function responseError(res, json) {
  const code = json?.code ?? CODES.SERVER_ERROR
  const retryAfter = isRateLimited(code) ? Number(res.headers.get('Retry-After')) || null : null
  return new ApiError(code, envelopeMessage(json), res.status, retryAfter, json?.error, json?.data, json?.metadata)
}

// Текст ошибки из конверта: error.error → code_detail. Опираться нужно на code, текст — для пользователя.
function envelopeMessage(json) {
  const err = json?.error
  const text = typeof err === 'string' ? err : err?.error
  return text || json?.code_detail || undefined
}

// Убирает null/undefined верхнего уровня: при создании необязательные поля просто не передаются
// (явный null для NOT NULL-колонок сервер отклоняет кодом 109).
export function omitNull(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v != null))
}

// Оборачивает тело в Request object: { data: { <key>: body } }.
export function wrapBody(key, body, options) {
  const req = { data: { [key]: body } }
  if (options !== undefined) req.options = options
  return req
}

export function optionalWriteBody(options) {
  return options == null ? undefined : { data: {}, options }
}

const actionErrorMessages = {
  [CODES.INVITATION_ALREADY_EXISTS]: 'Приглашение уже существует или доступ уже выдан через соединение.',
  [CODES.INVITATION_OWNER_FORBIDDEN]: 'Нельзя пригласить владельца: у него уже есть доступ.',
  [CODES.CONNECTION_DISABLED]: 'Включите соединение перед синхронизацией.',
  [CODES.IMPORTED_CAMERA_READ_ONLY]: 'Камера управляется через соединение. Её нельзя редактировать отдельно.',
  [CODES.IMPORTED_CAMERA_DELETE_VIA_CONNECTION]: 'Импортированную камеру можно удалить только вместе с соединением.',
  [CODES.ONVIF_CAMERA_AUTH_REJECTED]: 'Камера отклонила авторизацию ONVIF. Проверьте учётные данные ONVIF.',
  [CODES.ONVIF_CAMERA_TIMEOUT]: 'Камера не ответила по ONVIF. Проверьте соединение и повторите позже.',
}

export function describeApiError(e) {
  if (e instanceof ApiError) {
    if (isRateLimited(e.code) && e.retryAfter) return `Слишком много запросов, попробуйте через ${e.retryAfter} сек.`
    if (actionErrorMessages[e.code]) return actionErrorMessages[e.code]
  }
  return e?.message || 'Не удалось выполнить запрос.'
}

let refreshPromise = null
const stageListeners = new Set()

function reportStage(patch) {
  setExchange(patch)
  const snapshot = getExchange()
  for (const fn of stageListeners) fn(snapshot)
}

// Только однократный обмен СТАРОГО session JWT. Новый bearer сюда не передаётся.
async function runExchange() {
  let stage = 0
  try {
    reportStage({ status: 'running', stage, error: null })
    const exchange = async () => {
      // Внутри межвкладочной блокировки перепроверяем запись: другая вкладка могла
      // уже успешно завершить обмен и сохранить bearer.
      if (getAccessToken()) return getAccessToken()
      const legacy = getLegacyToken()
      if (!legacy) throw new ApiError(CODES.TOKEN_MISSING, 'Войдите в аккаунт заново', 401)
      const hint = decodeLegacyHint(legacy)
      stage = 1
      reportStage({ stage })
      const { res, json } = await hostFetch('/auth/new-refresh', {
        method: 'POST', headers: { Authorization: `Bearer ${legacy}`, 'x-pwa': getPWAHeader() },
      })
      stage = 2
      reportStage({ stage })
      if (!json || !res.ok || json.code !== CODES.TOKEN_REFRESHED) {
        if (getAccessToken()) return getAccessToken() // другая вкладка победила гонку
        const code = json?.code ?? CODES.SERVER_ERROR
        if (code === CODES.TOKEN_ERROR && !navigator.locks?.request) {
          await new Promise(resolve => {
            const timer = setTimeout(() => { window.removeEventListener('storage', changed); resolve() }, 2000)
            function changed(event) {
              if (event.key !== 'zc_bearer_session') return
              clearTimeout(timer)
              window.removeEventListener('storage', changed)
              resolve()
            }
            window.addEventListener('storage', changed)
          })
          if (getAccessToken()) return getAccessToken()
        }
        if (json && (isSessionDead(code) || res.status === 401)) clear()
        throw responseError(res, json)
      }
      if (typeof json.data?.token !== 'string') throw new ApiError(CODES.SERVER_ERROR, 'Сервер не вернул токен сессии', res.status)
      // UID — только неподтверждённая подсказка до GET /users/{id}; роль из JWT не используем.
      setBearer(json.data.token, { uid: hint?.uid ?? null })
      return json.data.token
    }
    // Web Locks сериализуют обмен во всех вкладках одной origin.
    const token = navigator.locks?.request
      ? await navigator.locks.request('zc-legacy-exchange', exchange)
      : await exchange()
    reportStage({ status: 'done', stage: ACCESS_STAGE_COUNT, error: null })
    return token
  } catch (e) {
    if (getAccessToken()) {
      reportStage({ status: 'done', stage: ACCESS_STAGE_COUNT, error: null })
      return getAccessToken()
    }
    const error = e instanceof ApiError ? e : new ApiError(CODES.SERVER_ERROR, 'Не удалось обменять старую сессию: проверьте сеть', 0)
    reportStage({ status: 'error', stage, error: error.message })
    throw error
  }
}

function decodeLegacyHint(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(part))
  } catch { return null }
}

function refreshAccessToken({ onStage } = {}) {
  if (!refreshPromise) refreshPromise = runExchange().finally(() => {
    refreshPromise = null
    stageListeners.clear()
  })
  if (onStage) { stageListeners.add(onStage); onStage(getExchange()) }
  return refreshPromise
}

async function ensureValidAccessToken() {
  if (!getAccessToken() && getLegacyToken()) await refreshAccessToken()
}

// Токен (share и access) передаётся в query как ?token= с дефисом каждые 10 символов.
// Backend снимает разделители строго позиционно (каждый 11-й символ), поэтому
// токен режется на кусочки по 10 символов и склеивается через дефис — это
// отличает разделитель от "-", которые могут встретиться в самом токене.
// Исключение — WebSocket /webrtc: там токен передаётся как есть (см. API.md, 1.4).
export function encodeQueryToken(token) {
  return token?.match(/.{1,10}/g)?.join('-') ?? ''
}

// Историческое имя, оставлено для существующих импортов.
export function encodeShareToken(token) {
  return encodeQueryToken(token)
}

// Актуальный access-токен: при необходимости ждёт обновления (для кода, которому токен нужен
// сразу, например <img>/fetch снимков). null, если токен получить не удалось.
export async function getValidAccessToken() {
  try {
    await ensureValidAccessToken()
  } catch {
    // сеть/сервер недоступны — отдаём что есть
  }
  return getAccessToken()
}

// bearer — явный токен для Authorization (например share-токен); тогда обновление access не выполняется.
export async function request(path, { method = 'GET', body, auth = true, allowNonZero = false, bearer = null, includeMetadata = false, base, signal, _isRetry = false } = {}) {
  throwIfAborted(signal)
  const headers = {}

  // Добавляем x-pwa header для auth эндпоинтов
  if (path.startsWith('/auth/login') || path.startsWith('/auth/register') || path.startsWith('/auth/new-refresh')) {
    headers['x-pwa'] = getPWAHeader()
  }

  if (body !== undefined) headers['Content-Type'] = 'application/json'

  if (bearer) {
    headers['Authorization'] = `Bearer ${bearer}`
  } else if (auth) {
    // Проверяем и обновляем access token при необходимости
    const dbgT = getActiveTrace() ? performance.now() : 0
    try {
      await ensureValidAccessToken()
    } catch (e) {
      // Если не удалось обновить токен, продолжаем с текущим (или без него)
    }
    if (dbgT) getActiveTrace()?.log('проверка access-токена', `${path}: ${Math.round(performance.now() - dbgT)}ms`)

    const token = getAccessToken()
    if (token) headers['Authorization'] = `Bearer ${token}`
  }

  let res
  let json = null
  const net = trackRequest()
  try {
    try {
      ;({ res, json } = await hostFetch(path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      }, { base }))
    } catch (e) {
      throwIfAborted(signal)
      throw new ApiError(CODES.SERVER_ERROR, 'Не удалось связаться с сервером', 0)
    }
    net.responded()

    if (!json) throw new ApiError(CODES.SERVER_ERROR, 'Некорректный ответ сервера', res.status)
  } finally {
    net.end()
  }

  if (!res.ok || !isSuccess(json.code)) {
    // Bearer нельзя обновить. Только прямой отказ авторизации отзывает локальный вход;
    // при параллельном входе другой вкладки повторяем один раз с её новым bearer.
    if (auth && !bearer && res.status === 401 && isSessionDead(json.code)) {
      const sent = headers['Authorization']?.slice(7) || null
      if (!_isRetry && SAFE_METHODS.has(method.toUpperCase()) && getAccessToken() && getAccessToken() !== sent) {
        return request(path, { method, body, auth, allowNonZero, bearer, includeMetadata, base, signal, _isRetry: true })
      }
      if (sent) clear(sent)
    }
    if (allowNonZero) return { code: json.code, data: json.data ?? null, ...(includeMetadata ? { metadata: json.metadata ?? null } : {}) }
    throw responseError(res, json)
  }

  if (allowNonZero) return { code: json.code, data: json.data ?? null, ...(includeMetadata ? { metadata: json.metadata ?? null } : {}) }
  if (includeMetadata) return { code: json.code, data: json.data ?? null, metadata: json.metadata ?? null }
  return json.data
}

// GET бинарного ресурса (изображение и т.п.) с заголовком Authorization — для эндпоинтов,
// которые не принимают ?token=. Возвращает Blob; ошибки приходят обычным конвертом.
export async function fetchAuthorizedBlob(path, { range, ifRange, signal, expectImage = false, isVisible, _isRetry = false } = {}) {
  throwIfAborted(signal)
  try {
    await ensureValidAccessToken()
  } catch {
    // продолжаем с текущим токеном
  }
  const token = getAccessToken()
  const queue = expectImage ? queueSnapshot : queuePhoto
  const key = JSON.stringify([path, token, range, ifRange])
  return queue(key, signal, async sharedSignal => {
    if (getAccessToken() !== token) throw new DOMException('Session changed', 'AbortError')
    return loadBlob(path, { range, ifRange, signal: sharedSignal, expectImage, token })
  }, isVisible).catch(error => {
    throwIfAborted(signal)
    if (!_isRetry && error.httpStatus === 401 && isSessionDead(error.code) && getAccessToken() && getAccessToken() !== token) {
      return fetchAuthorizedBlob(path, { range, ifRange, signal, expectImage, isVisible, _isRetry: true })
    }
    throw error
  })
}

async function loadBlob(path, { range, ifRange, signal, expectImage, token }) {
  const net = trackRequest()
  let res
  let json, blob
  try {
    try {
      const headers = {}
      if (token) headers.Authorization = `Bearer ${token}`
      if (range != null) headers.Range = range
      if (ifRange != null) headers['If-Range'] = ifRange
      ;({ res, json, blob } = await hostFetch(path, { headers, signal }, { expectJson: false, expectImage }))
    } catch {
      throwIfAborted(signal)
      throw new ApiError(CODES.SERVER_ERROR, 'Не удалось связаться с сервером', 0)
    }
    net.responded()
    if (blob) return blob
    if (!json) throw new ApiError(CODES.SERVER_ERROR, 'Некорректный ответ сервера', res.status)
  } finally {
    net.end()
  }
  const code = json?.code ?? CODES.SERVER_ERROR
  if (res.status === 401 && isSessionDead(code)) {
    if (token) clear(token)
  }
  throw responseError(res, json)
}

export { refreshAccessToken }
