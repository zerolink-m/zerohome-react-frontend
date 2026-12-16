import { useEffect, useRef, useState } from 'react'
import StreamStages from './StreamStages'
import { hlsPlaylistUrl } from '../../api/streaming'
import { chooseMediaServer, markMediaServerFailed, servers } from '../../api/endpoints'
import { debugLog } from '../../utils/debugLog'
import { streamErrorDebug, streamErrorDebugEnabled } from '../../utils/streamErrorDebug'
import { watchLivePlayback, playbackSample } from '../../utils/livePlayback'
import { diagnoseNativeHls, mediaTransportFailure } from '../../utils/hlsDiagnostics'
import { ensureServerClock, getServerNowSeconds, hasServerClock, toEpochSeconds } from '../../api/serverTime'

// Имя сегмента: seg_<seq>_<timestamp>.ts. Считаем, что timestamp — время начала сегмента (UTC).
const SEGMENT_RE = /seg_\d+_(\d+(?:\.\d+)?)\.ts/
const LATENCY_SANE_MAX_SECONDS = 600 // больше — значит часы/единицы не сошлись, не показываем

// HLS player с использованием hls.js или нативной поддержки
const HLS_STEPS = ['Запрос плейлиста', 'Манифест получен', 'Загрузка сегментов', 'Воспроизведение']

// hls.js also labels empty playlists and parsing errors as network errors.
// Only a failed load from the selected origin can count against its health.
export function isHlsTransportFailure(Hls, data, playlistUrl, base) {
  if (data.type !== Hls.ErrorTypes.NETWORK_ERROR || !/Load(?:Error|TimeOut)$/.test(data.details)) return false
  const network = data.networkDetails
  const resource = data.context?.url || data.url || data.response?.url
    || (data.details.startsWith('key') ? data.frag?.decryptdata?.uri : data.frag?.url)
  if (!resource) return false
  const endpoint = new URL(base)
  const prefix = `${endpoint.pathname.replace(/\/+$/, '')}/`
  const isPinned = (uri) => {
    try {
      const url = new URL(uri, playlistUrl)
      return url.origin === endpoint.origin && url.pathname.startsWith(prefix)
    } catch {
      return false
    }
  }
  const responseUrl = network?.responseURL || network?.url
  if (!isPinned(resource) || (responseUrl && !isPinned(responseUrl))) return false

  const code = data.response?.code ?? network?.status
  if (code === 0 || (code == null && data.details.endsWith('TimeOut'))) return true
  if (code !== 502 && code !== 503 && code !== 504) return false
  const contentType = network?.getResponseHeader?.('content-type') ?? network?.headers?.get?.('content-type') ?? ''
  // CursedJSON can also report e.g. a provider's archive failure as 502.
  return !contentType.toLowerCase().includes('json')
}

export default function HLSPlayer({ camId, authToken, onError, onPlaying, onLatency, onForbidden, onRetry }) {
  const videoRef = useRef(null)
  const onLatencyRef = useRef(onLatency)
  onLatencyRef.current = onLatency
  const [status, setStatus] = useState('connecting')
  const [errorMessage, setErrorMessage] = useState('')
  const [stage, setStage] = useState(0)
  const [failedStage, setFailedStage] = useState(null)

  useEffect(() => {
    const video = videoRef.current
    if (!camId || !video) return
    const base = chooseMediaServer()
    const nodeIndex = servers.findIndex(server => server.address === base)
    let mode = video.canPlayType('application/vnd.apple.mpegurl') ? 'native' : 'hls.js'
    let cancelled = false
    let hls = null
    let currentStage = 0
    let recovering = false
    let probing = false
    const controller = new AbortController()
    setStage(0)
    setFailedStage(null)
    setErrorMessage('')
    setStatus('connecting')
    const bump = (next) => {
      if (!cancelled && next > currentStage) {
        clearTimeout(manifestTimer)
        currentStage = next
        setStage(next)
      }
    }
    const videoListeners = []
    const listen = (event, handler) => {
      video.addEventListener(event, handler)
      videoListeners.push([event, handler])
    }
    let latencyInterval = null
    const report = (event, fields = {}) => {
      if (!cancelled && streamErrorDebugEnabled('hls')) {
        streamErrorDebug('hls', event, { camId, nodeIndex, mode, stage: String(currentStage), ...playbackSample(video), ...fields })
      }
    }
    const fail = (message, reason) => {
      if (cancelled) return
      report('failure', { reason })
      setFailedStage(currentStage)
      setStatus('error')
      setErrorMessage(message)
      cleanup()
      onError?.(message, { reason, serverAddress: base })
    }
    let manifestTimer
    let stopWatch
    const startWatch = () => {
      manifestTimer = setTimeout(() => {
        if (!probing) fail('Плейлист HLS не загрузился вовремя', 'manifest-timeout')
      }, 15_000)
      stopWatch = watchLivePlayback(video, {
        onProgress() {
          if (cancelled || probing) return
          bump(3)
          setStatus('playing')
          onPlaying?.()
        },
        onStall(sample) {
          if (cancelled || probing) return
          report('stall', sample)
          fail('Воспроизведение HLS остановилось', 'no-frames')
        },
      })
    }

    const detach = () => {
      clearTimeout(manifestTimer)
      stopWatch?.()
      videoListeners.forEach(([event, handler]) => video.removeEventListener(event, handler))
      videoListeners.length = 0
      clearInterval(latencyInterval)
      if (onLatencyRef.current) onLatencyRef.current(null)
      hls?.destroy()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }

    const cleanup = () => {
      if (cancelled) return
      cancelled = true
      controller.abort()
      detach()
    }

    const initFailed = () => fail('Не удалось инициализировать HLS плеер', 'init')
    async function start(playlistUrl = hlsPlaylistUrl(camId, authToken, base)) {
      startWatch()
      const play = () => video.play().catch((error) => {
        if (error.name !== 'AbortError') report('play-rejected', { errorName: error.name })
      })
      listen('ended', () => fail('Трансляция HLS завершилась', 'ended'))
      if (mode === 'native') {
        listen('loadedmetadata', () => {
          bump(1)
          play()
        })
        listen('canplay', () => bump(2))
        listen('error', async () => {
          if (cancelled || probing) return
          probing = true
          const mediaCode = video.error?.code
          report('native-error', { reason: mediaCode === 4 ? 'MEDIA_ERR_SRC_NOT_SUPPORTED' : 'media' })
          const inspectBody = mediaCode === 4 || streamErrorDebugEnabled('hls')
          if (navigator.onLine !== false && (onForbidden || inspectBody || mediaCode === 2)) {
            const result = await diagnoseNativeHls(playlistUrl, controller.signal, inspectBody)
            if (cancelled || !result) return
            report('playlist-probe', result)
            if (mediaTransportFailure(result)) markMediaServerFailed(base)
            if (result.status === 403 && onForbidden) {
              cleanup()
              onForbidden()
              return
            }
            if (mediaCode === 4 && result.status === 200 && result.bodyKind === 'playlist') {
              // Chromium can reject native HLS even when the playlist is readable.
              // Keep the same endpoint and format. Only the native branch can switch.
              report('native-fallback', { reason: 'MEDIA_ERR_SRC_NOT_SUPPORTED' })
              detach()
              mode = 'hls.js'
              probing = false
              currentStage = 0
              setStage(0)
              setStatus('connecting')
              return start(playlistUrl).catch(initFailed)
            }
          }
          fail('Ошибка воспроизведения HLS потока', 'native-error')
        })
        video.src = playlistUrl
        return
      }

      let Hls
      try {
        Hls = (await import('hls.js')).default
      } catch {
        fail('Не удалось загрузить HLS плеер', 'import')
        return
      }
      if (cancelled) return
      if (!Hls.isSupported()) {
        fail('Браузер не поддерживает HLS', 'unsupported')
        return
      }
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
      })

      // Задержка = серверное «сейчас» − время захвата кадра, который проигрывается.
      // Время кадра = timestamp сегмента (из имени) + смещение currentTime внутри сегмента.
      // Работает только в режиме hls.js: в нативном HLS (Safari/часть Android) нет события смены сегмента.
      let currentFrag = null
      ensureServerClock()
      hls.on(Hls.Events.FRAG_CHANGED, (event, data) => {
        const f = data?.frag
        const m = SEGMENT_RE.exec(f?.relurl || f?.url || '')
        currentFrag = m ? { ts: toEpochSeconds(Number(m[1])), start: f.start } : null
      })
      latencyInterval = setInterval(() => {
        if (cancelled || !onLatencyRef.current) return
        if (!currentFrag || !hasServerClock() || video.readyState < 2) return
        const captured = currentFrag.ts + (video.currentTime - currentFrag.start)
        const latency = Math.max(0, getServerNowSeconds() - captured)
        onLatencyRef.current(latency <= LATENCY_SANE_MAX_SECONDS ? latency : null)
      }, 500)

      hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
        if (cancelled) return
        bump(1)
        debugLog('hls', 'manifest parsed', {
          levels: data.levels?.length,
          firstLevel: data.firstLevel,
          audioTracks: data.audioTracks?.length,
          subtitles: data.subtitleTracks?.length
        })
        play()
      })

      hls.on(Hls.Events.FRAG_LOADED, (event, data) => {
        if (cancelled) return
        bump(2)
        debugLog('hls', 'fragment loaded', {
          sn: data.frag?.sn,
          level: data.frag?.level,
          duration: data.frag?.duration,
          stats: {
            loaded: data.stats?.loaded,
            bwEstimate: data.stats?.bwEstimate
          }
        })
      })

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (cancelled) return
        report('player-error', {
          type: data.type, details: data.details, fatal: data.fatal,
          status: data.response?.code ?? data.networkDetails?.status,
        })
        // hls.js exposes the HTTP status; native video errors do not. Don't probe the URL again.
        if (onForbidden && data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            (data.response?.code ?? data.networkDetails?.status) === 403) {
          cleanup()
          onForbidden()
          return
        }
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              if (isHlsTransportFailure(Hls, data, playlistUrl, base)) markMediaServerFailed(base)
              fail('Ошибка сети при загрузке HLS потока', 'network')
              break
            case Hls.ErrorTypes.MEDIA_ERROR:
              if (!recovering) {
                recovering = true
                try {
                  hls.recoverMediaError()
                  return
                } catch { /* Hand off to the parent retry/fallback policy. */ }
              }
              fail('Не удалось воспроизвести HLS поток', 'media')
              break
            default:
              fail('Критическая ошибка HLS плеера', 'fatal')
          }
        }
      })
      listen('error', () => report('video-error'))
      hls.loadSource(playlistUrl)
      if (!cancelled) hls.attachMedia(video)
    }

    start().catch(initFailed)
    return cleanup
  }, [camId, authToken, onError, onPlaying, onForbidden])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        controls
        muted
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
        }}
      />

      <StreamStages
        steps={HLS_STEPS}
        stage={stage}
        finished={status === 'playing'}
        error={status === 'error' ? errorMessage : null}
        failedStage={failedStage}
        onRetry={onRetry}
      />
    </div>
  )
}
