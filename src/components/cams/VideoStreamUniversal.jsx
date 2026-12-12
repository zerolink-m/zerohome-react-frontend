import { useEffect, useLayoutEffect, useState, useRef, useCallback, useSyncExternalStore, useId } from 'react'
import { getSupportedStreams, getSupportedStreamsRetryDelay } from '../../api/streaming'
import { getCam } from '../../api/cams'
import { getAccessToken, subscribe as subscribeToAuth } from '../../api/authStore'
import { CODES, isAuthError } from '../../api/codes'
import { markServerFailed, selectServer, serverSettings } from '../../api/endpoints'
import { WEBRTC_CLOSE } from '../../api/webrtcSignaling'
import { checkWebRTCAvailability, subscribeToWebRTCChanges } from '../../api/webrtcCheck'
import { checkBrowserSupport, selectBestFormat, getFormatDescription } from '../../utils/streamFormats'
import { useTheme } from '../../context/ThemeContext'
import { debugLog } from '../../utils/debugLog'
import WebRTCPlayer from './WebRTCPlayer'
import { webrtcLog } from '../../utils/webrtcDebug'
import HLSPlayer from './HLSPlayer'
import FMP4Player from './FMP4Player'
import LatencyIndicator from './LatencyIndicator'
import Spinner from '../Spinner'

const overlayBtnStyle = {
  background: 'rgba(0,0,0,0.5)',
  border: '1px solid rgba(255,255,255,0.15)',
  borderRadius: 8,
  color: '#fff',
  fontSize: 11,
  padding: '6px 10px',
  cursor: 'pointer',
}

const overlayCardStyle = {
  position: 'absolute',
  bottom: 10,
  left: 10,
  background: 'rgba(0,0,0,0.5)',
  border: '1px solid rgba(255,255,255,0.15)',
  borderRadius: 12,
  backdropFilter: 'blur(10px)',
  padding: 12,
  maxWidth: 'calc(100% - 20px)',
}

const FORMAT_NAMES = { webrtc: 'WebRTC', hls: 'HLS', fmp4: 'fMP4' }
// GET /cams/{id} returns NOT_FOUND for cameras that are missing or no longer visible.
const CAMERA_ACCESS_DENIED = new Set([CODES.NOT_FOUND, CODES.FORBIDDEN, CODES.FORBIDDEN_ROLE, CODES.FORBIDDEN_RESOURCE])
const websocketRetryDelay = (factor) => {
  const { reconnectDelayMs, maxReconnectDelayMs } = serverSettings.websocket
  return Math.min(reconnectDelayMs * factor, maxReconnectDelayMs)
}
const makeFormat = (list, key) =>
  list.find(f => f.format === key) || { format: key, name: FORMAT_NAMES[key] || key, enabled: true, latency: '' }

// Универсальный видео стрим с автоматическим выбором формата
// Приоритеты: предпочитаемый протокол из настроек > остальные по умолчанию (WebRTC > HLS > fMP4)
// latencyOverlay — показывать задержку поверх видео (в сетке multi-view), а не над окном.
export default function VideoStreamUniversal({ camId, authToken, children, latencyOverlay = false, publicShare = false }) {
  const containerRef = useRef(null)
  const formatButtonRef = useRef(null)
  const formatSelectorId = useId()
  const latencySetterRef = useRef(null)
  const handleLatency = useCallback((v) => latencySetterRef.current?.(v), [])
  const { preferredStreamFormat } = useTheme()
  const sessionToken = useSyncExternalStore(subscribeToAuth, getAccessToken, getAccessToken)
  // The multiview can pass the session token explicitly; a public route is never an account stream.
  const accountToken = !publicShare && (!authToken || authToken === sessionToken) ? sessionToken : null
  const accessCheckRef = useRef(null)
  const reconnectServerRef = useRef(null)
  const failedWebsocketsRef = useRef(new Set())
  const websocketRetriesRef = useRef(0)
  const webrtcRejectedRef = useRef(false)
  const [accessStatus, setAccessStatus] = useState(null)
  const shareForbidden = accessStatus === 'share-forbidden'
  const webrtcRejected = accessStatus === 'webrtc-rejected'
  const accessDenied = accessStatus === 'denied' || shareForbidden || webrtcRejected
  const [status, setStatus] = useState('loading')
  const [errorMessage, setErrorMessage] = useState('')
  const [selectedFormat, setSelectedFormat] = useState(null)
  const [supportedFormats, setSupportedFormats] = useState([])
  const [isPlaying, setIsPlaying] = useState(false)
  const [showFormatSelector, setShowFormatSelector] = useState(false)
  const [attempt, setAttempt] = useState(0) // счётчик попыток — перемонтирует плеер
  const [reconnectMsg, setReconnectMsg] = useState('')
  const retryTimerRef = useRef(null)
  const [forcedFormat, setForcedFormat] = useState(null)
  const forcedRef = useRef(null)
  forcedRef.current = forcedFormat
  const [formatRequest, setFormatRequest] = useState(0)
  const [forceChoice, setForceChoice] = useState(false)
  const cycleRef = useRef(0) // сколько полных кругов по форматам без успеха
  const manualFormatRef = useRef(null) // формат, выбранный пользователем вручную
  const formatsRef = useRef([])
  const currentFormatRef = useRef(null)
  const preferredRef = useRef(preferredStreamFormat)
  preferredRef.current = preferredStreamFormat
  currentFormatRef.current = selectedFormat?.format
  formatsRef.current = supportedFormats

  useLayoutEffect(() => {
    setAccessStatus(null)
    return () => {
      accessCheckRef.current = null
      reconnectServerRef.current = null
      failedWebsocketsRef.current.clear()
      websocketRetriesRef.current = 0
      webrtcRejectedRef.current = false
      cycleRef.current = 0
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [camId, authToken, accountToken, publicShare])
  useLayoutEffect(() => () => {
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
  }, [selectedFormat?.format])
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    const onChange = () => {
      const el = document.fullscreenElement || document.webkitFullscreenElement
      setIsFullscreen(!!el && el === containerRef.current)
    }
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('webkitfullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('webkitfullscreenchange', onChange)
    }
  }, [])

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const current = document.fullscreenElement || document.webkitFullscreenElement
    if (current === el) {
      ;(document.exitFullscreen || document.webkitExitFullscreen)?.call(document)
      return
    }
    const req = el.requestFullscreen || el.webkitRequestFullscreen
    if (req) {
      Promise.resolve(req.call(el)).catch(() => {})
      return
    }
    // iPhone Safari: нет fullscreen для элементов — используем нативный режим <video>
    const video = el.querySelector('video')
    if (video?.webkitEnterFullscreen) video.webkitEnterFullscreen()
  }, [])

  // Загрузка поддерживаемых форматов
  useEffect(() => {
    if (accessDenied) return
    let cancelled = false
    let timer = null

    async function loadFormats() {
      try {
        debugLog('stream', 'loading supported formats')
        const data = await getSupportedStreams({ refresh: formatRequest > 0 })

        if (cancelled) return

        const formats = data.filter(item => item && Object.prototype.hasOwnProperty.call(FORMAT_NAMES, item.format))
        debugLog('stream', 'supported formats from server', formats)

        setSupportedFormats(formats)

        // Проверяем доступность WebRTC через специальный endpoint
        const webrtcServerAvailable = checkWebRTCAvailability()
        if (cancelled) return
        debugLog('stream', 'webrtc server availability check', { available: webrtcServerAvailable })

        // Автоматический выбор оптимального формата
        const browserSupport = checkBrowserSupport()
        debugLog('stream', 'browser support', browserSupport)

        // Если WebRTC недоступен на сервере, отключаем его в browserSupport
        const effectiveSupport = {
          ...browserSupport,
          webrtc: browserSupport.webrtc && webrtcServerAvailable && !webrtcRejectedRef.current
        }

        debugLog('stream', 'effective support (after server check)', effectiveSupport)

        // Выбираем формат с учётом предпочтения пользователя
        const canChoose = (format) => format !== 'webrtc' || !webrtcRejectedRef.current
        const best = forcedRef.current && canChoose(forcedRef.current)
          ? makeFormat(formats, forcedRef.current)
          : formats.find(f => f.enabled && f.format === manualFormatRef.current && canChoose(f.format)) ||
            selectBestFormat(formats.filter(f => effectiveSupport[f.format]), effectiveSupport, preferredStreamFormat)
        debugLog('stream', 'selected format', best)

        if (!accessCheckRef.current) setSelectedFormat(best)
        setErrorMessage('')
        setStatus('ready')
      } catch (e) {
        if (cancelled) return
        debugLog('stream', 'error loading formats', e)
        setStatus('error')
        setErrorMessage('Не удалось загрузить список форматов. Повторяем попытку…')
        timer = setTimeout(loadFormats, getSupportedStreamsRetryDelay())
      }
    }

    loadFormats()

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [preferredStreamFormat, formatRequest, accessDenied])

  // Подписка на изменения доступности WebRTC
  useEffect(() => {
    if (accessDenied) return
    const unsubscribe = subscribeToWebRTCChanges((available) => {
      // Don't move an active player because a different connection went down or recovered.
      if (!available || selectedFormat || forcedRef.current || accessCheckRef.current || webrtcRejectedRef.current) return
      if (!checkBrowserSupport().webrtc) return
      const format = supportedFormats.find(item => item.format === 'webrtc' && item.enabled)
      if (format) setSelectedFormat(format)
    })

    return unsubscribe
  }, [selectedFormat, supportedFormats, accessDenied])

  // Порядок попыток: выбранное вручную / предпочитаемое → WebRTC (если доступен) → HLS → fMP4.
  // Попытки циклические: после последнего формата снова идём с начала, не останавливаясь.
  const buildOrder = useCallback(() => {
    const support = checkBrowserSupport()
    support.webrtc = support.webrtc && !webrtcRejectedRef.current && checkWebRTCAvailability()
    const first = manualFormatRef.current || preferredRef.current
    const priority = [first, ...['webrtc', 'hls', 'fmp4'].filter(f => f !== first)]
    return priority.filter(f => support[f] && formatsRef.current.some(s => s.enabled && s.format === f))
  }, [])

  const retryAfterFailure = useCallback((message, { code, wsCloseCode, transportFailure, serverAddress } = {}) => {
    if (retryTimerRef.current !== null) return // повторная попытка уже запланирована
    const current = currentFormatRef.current
    const isWebrtc = current === 'webrtc'
    let alternateWebsocket = false
    if (isWebrtc) {
      websocketRetriesRef.current += 1
      if (!serverSettings.failover.enabled) {
        if (serverAddress) reconnectServerRef.current = { camId, authToken, accountToken, publicShare, address: serverAddress }
      } else if (transportFailure && serverAddress) {
        markServerFailed(serverAddress, 'websocket')
        // Exclude nodes already tried this round even when the shared cooldown is zero or has elapsed.
        failedWebsocketsRef.current.add(serverAddress)
        alternateWebsocket = !!selectServer('websocket', { exclude: failedWebsocketsRef.current, advance: false })
      }
      if (!alternateWebsocket) failedWebsocketsRef.current.clear()
    }
    debugLog('stream', 'format failed', { format: current, message })
    webrtcLog('ошибка формата, автопереподключение', { format: current, причина: message })

    if (isWebrtc && (alternateWebsocket || wsCloseCode === WEBRTC_CLOSE.RESTARTED || wsCloseCode === WEBRTC_CLOSE.UNAVAILABLE)) {
      setIsPlaying(false)
      setReconnectMsg(message)
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null
        setAttempt(a => a + 1)
      }, websocketRetryDelay((wsCloseCode === WEBRTC_CLOSE.UNAVAILABLE ? 4 : 1) * websocketRetriesRef.current))
      return
    }

    if (!forcedRef.current && code === CODES.CLOUD_CAMERA_REQUIRES_HLS && checkBrowserSupport().hls) {
      const hls = formatsRef.current.find(f => f.enabled && f.format === 'hls')
      if (hls) {
        setIsPlaying(false)
        setReconnectMsg(message)
        setSelectedFormat(hls)
        setAttempt(a => a + 1)
        return
      }
    }

    if (forcedRef.current) {
      // Принудительный режим: всегда стучимся только в выбранный формат, игнорируя любые условия
      setIsPlaying(false)
      setReconnectMsg(message || 'Ошибка потока')
      cycleRef.current += 1
      const delay = isWebrtc ? websocketRetryDelay(2 * websocketRetriesRef.current) : Math.min(1000 * cycleRef.current, 5000)
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null
        setSelectedFormat(makeFormat(formatsRef.current, forcedRef.current))
        setAttempt(a => a + 1)
      }, delay)
      webrtcLog('повтор запланирован (принудительный формат)', { format: current, задержка_мс: delay })
      return
    }

    const order = buildOrder()
    if (!order.length) order.push(current)
    const idx = order.indexOf(current)
    const nextIdx = (idx + 1) % order.length
    const wrapped = idx === -1 ? false : idx + 1 >= order.length
    if (wrapped) cycleRef.current += 1
    const delay = isWebrtc && order[nextIdx] === 'webrtc'
      ? websocketRetryDelay(3 * websocketRetriesRef.current)
      : wrapped ? Math.min(1500 * cycleRef.current, 10000) : 300
    webrtcLog('повтор запланирован', { из: current, в: order[nextIdx], задержка_мс: delay, круг: cycleRef.current })

    setIsPlaying(false)
    setReconnectMsg(message || 'Ошибка потока')
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null
      const next = formatsRef.current.find(f => f.enabled && f.format === order[nextIdx])
      if (next) setSelectedFormat(next)
      setAttempt(a => a + 1)
    }, delay)
  }, [authToken, accountToken, camId, publicShare, buildOrder])

  const handleShareForbidden = useCallback(() => {
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
    accessCheckRef.current = {}
    setAccessStatus('share-forbidden')
    setIsPlaying(false)
    setReconnectMsg('')
    setShowFormatSelector(false)
  }, [])

  const handleError = useCallback(async (message, details) => {
    if (retryTimerRef.current !== null || accessCheckRef.current) return
    const policyRejected = details?.wsCloseCode === WEBRTC_CLOSE.POLICY
    const stop = (status) => {
      accessCheckRef.current = {} // Block further failures and format switches for this stream identity.
      setAccessStatus(status)
      setIsPlaying(false)
      setReconnectMsg('')
      setShowFormatSelector(false)
    }
    if (!accountToken || getAccessToken() !== accountToken) {
      if (policyRejected) stop('webrtc-rejected')
      else retryAfterFailure(message, details)
      return
    }

    // No socket was attempted while the pool was cooling down. Don't poll camera access at every retry.
    if (details?.noWebsocketServer) {
      retryAfterFailure(message, details)
      return
    }

    const check = {}
    accessCheckRef.current = check
    setAccessStatus('checking')
    setIsPlaying(false)
    let accessConfirmed = false
    let denied = false
    try {
      await getCam(camId)
      accessConfirmed = true
    } catch (error) {
      // The browser cannot expose an HTTP upgrade status on WS 1006. Check camera access
      // before cooling down an endpoint based on an otherwise ambiguous transport failure.
      const code = String(error?.code)
      denied = CAMERA_ACCESS_DENIED.has(code) || ((policyRejected || details?.transportFailure) && isAuthError(code))
    }
    if (accessCheckRef.current !== check || getAccessToken() !== accountToken) return
    if (denied) {
      stop('denied')
      return
    }
    if (policyRejected) {
      webrtcRejectedRef.current = true
      // 1008 also covers a disabled or rate-limited WebRTC service. Only fall back when
      // the camera API independently confirmed access and another format can be used.
      if (!accessConfirmed || forcedRef.current || !buildOrder().length) {
        stop('webrtc-rejected')
        return
      }
    }
    accessCheckRef.current = null
    setAccessStatus(null)
    retryAfterFailure(message, details)
  }, [camId, accountToken, buildOrder, retryAfterFailure])

  const handlePlaying = useCallback(() => {
    if (accessCheckRef.current) return
    cycleRef.current = 0
    if (currentFormatRef.current === 'webrtc') {
      websocketRetriesRef.current = 0
      failedWebsocketsRef.current.clear()
    }
    setReconnectMsg('')
    setIsPlaying(true)
  }, [])

  const retryWebrtcNow = () => {
    if (accessCheckRef.current) return
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
    setAttempt(a => a + 1)
  }

  const changeFormat = (format) => {
    if (accessCheckRef.current || (format.format === 'webrtc' && webrtcRejectedRef.current)) return
    const nextForced = forceChoice ? format.format : null
    setForcedFormat(nextForced)
    forcedRef.current = nextForced
    manualFormatRef.current = format.format
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
    cycleRef.current = 0
    websocketRetriesRef.current = 0
    reconnectServerRef.current = null
    failedWebsocketsRef.current.clear()
    setSelectedFormat(format)
    setShowFormatSelector(false)
    formatButtonRef.current?.focus()
    setIsPlaying(false)
    setReconnectMsg('')
    setAttempt(a => a + 1)
  }

  function refreshFormats(autoSelect = false) {
    if (accessCheckRef.current) return
    if (autoSelect) {
      manualFormatRef.current = null
      forcedRef.current = null
      setForcedFormat(null)
      setForceChoice(false)
    }
    clearTimeout(retryTimerRef.current)
    retryTimerRef.current = null
    cycleRef.current = 0
    websocketRetriesRef.current = 0
    reconnectServerRef.current = null
    failedWebsocketsRef.current.clear()
    setSelectedFormat(null)
    setIsPlaying(false)
    setReconnectMsg('')
    setStatus('loading')
    setFormatRequest(value => value + 1)
  }

  const enabledFormats = supportedFormats.filter(f => f.enabled && (f.format !== 'webrtc' || !webrtcRejectedRef.current))
  const activeFormat = accessDenied ? null : selectedFormat
  const checkingAccess = accessStatus === 'checking'
  const reconnect = reconnectServerRef.current
  const reconnectServer = reconnect && reconnect.camId === camId && reconnect.authToken === authToken &&
    reconnect.accountToken === accountToken && reconnect.publicShare === publicShare ? reconnect.address : undefined

  return (
    <div>
    {!accessDenied && !latencyOverlay && !isFullscreen && <LatencyIndicator setterRef={latencySetterRef} />}
    <div
      ref={containerRef}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !showFormatSelector || accessDenied || checkingAccess) return
        event.preventDefault()
        event.stopPropagation()
        setShowFormatSelector(false)
        formatButtonRef.current?.focus({ preventScroll: true })
      }}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: isFullscreen ? undefined : '16 / 9',
        height: isFullscreen ? '100%' : undefined,
        background: '#000',
        borderRadius: isFullscreen ? 0 : 14,
        overflow: 'hidden',
      }}
    >
      {!activeFormat && (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 8, padding: '8px 8px 36px', color: '#eee', textAlign: 'center', fontSize: 12 }}>
          {accessDenied ? (
            <div role="alert">
              {webrtcRejected
                ? 'Сервер отклонил подключение WebRTC.'
                : shareForbidden
                  ? 'Нет доступа к трансляции по этой ссылке. Попросите владельца камеры прислать новую ссылку.'
                  : 'Камера недоступна. Проверьте права доступа или выберите другую камеру.'}
            </div>
          ) : status === 'loading' ? <Spinner /> : (
            <>
              <div role={status === 'error' ? 'alert' : 'status'}>{status === 'error' ? errorMessage : 'Нет доступных форматов'}</div>
              <button type="button" style={overlayBtnStyle} disabled={checkingAccess} onClick={() => refreshFormats()}>Повторить</button>
            </>
          )}
        </div>
      )}
      {!accessDenied && (latencyOverlay || isFullscreen) && <LatencyIndicator setterRef={latencySetterRef} overlay />}
      {activeFormat?.format === 'webrtc' && (
        <>
          {debugLog('stream', 'rendering WebRTCPlayer component')}
          <WebRTCPlayer
            key={`webrtc-${camId}-${attempt}`}
            reconnectServer={reconnectServer}
            excludeServers={failedWebsocketsRef.current}
            camId={camId}
            authToken={authToken}
            onError={handleError}
            onPlaying={handlePlaying}
            onRetry={retryWebrtcNow}
          />
        </>
      )}

      {activeFormat?.format === 'hls' && (
        <>
          {debugLog('stream', 'rendering HLSPlayer component')}
          <HLSPlayer
            key={`hls-${camId}-${attempt}`}
            camId={camId}
            authToken={authToken}
            onError={handleError}
            onPlaying={handlePlaying}
            onLatency={handleLatency}
            onForbidden={publicShare ? handleShareForbidden : undefined}
          />
        </>
      )}

      {activeFormat?.format === 'fmp4' && (
        <>
          {debugLog('stream', 'rendering FMP4Player component')}
          <FMP4Player
            key={`fmp4-${camId}-${attempt}`}
            camId={camId}
            authToken={authToken}
            onError={handleError}
            onPlaying={handlePlaying}
          />
        </>
      )}

      {!accessDenied && !isPlaying && (checkingAccess || reconnectMsg) && (
        <div role={checkingAccess ? 'status' : undefined} style={{ position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)', zIndex: 2, ...overlayBtnStyle, cursor: 'default', textAlign: 'center' }}>
          {checkingAccess ? 'Проверяем доступ к камере…' : `${reconnectMsg} — переподключение…`}
        </div>
      )}

      {!accessDenied && isPlaying && children && <div style={overlayCardStyle}>{children}</div>}

      {!accessDenied && (selectedFormat || enabledFormats.length > 0) && (
        <div style={{ position: 'absolute', bottom: 10, right: 10, display: 'flex', gap: 8, zIndex: 51 }}>
          <button
            type="button"
            ref={formatButtonRef}
            disabled={checkingAccess}
            onClick={(event) => {
              if (!showFormatSelector) {
                setForceChoice(Boolean(forcedFormat))
                event.currentTarget.focus({ preventScroll: true })
              }
              setShowFormatSelector(value => !value)
            }}
            style={overlayBtnStyle}
            aria-expanded={showFormatSelector && !checkingAccess}
            aria-controls={showFormatSelector && !checkingAccess ? formatSelectorId : undefined}
          >
            {selectedFormat ? getFormatDescription(selectedFormat.format) : 'Выбрать формат'}{forcedFormat ? ' • зафиксирован' : ''}
          </button>
          {isPlaying && (
            <button
              type="button"
              onClick={toggleFullscreen}
              style={overlayBtnStyle}
              aria-label={isFullscreen ? 'Выйти из полного экрана' : 'Во весь экран'}
            >
              {isFullscreen ? '⤡ Свернуть' : '⤢ Во весь экран'}
            </button>
          )}
        </div>
      )}

      {!accessDenied && !checkingAccess && showFormatSelector && (
        <div
          id={formatSelectorId}
          style={{
            position: 'absolute',
            bottom: 46,
            right: 10,
            zIndex: 52,
            background: 'rgba(0,0,0,0.94)',
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: 12,
            padding: 12,
            width: 'min(240px, calc(100% - 20px))',
            maxHeight: 'calc(100% - 50px)',
            overflowY: 'auto',
            color: '#eee',
          }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginBottom: 8 }}>
            <input type="checkbox" checked={forceChoice} onChange={event => setForceChoice(event.target.checked)} />
            Использовать только выбранный формат
          </label>
          {enabledFormats.map(format => (
            <button
              type="button"
              key={format.format}
              aria-pressed={selectedFormat?.format === format.format}
              onClick={() => changeFormat(format)}
              style={{
                ...overlayBtnStyle,
                width: '100%',
                marginBottom: 6,
                textAlign: 'start',
                background: selectedFormat?.format === format.format ? 'rgba(99, 102, 241, 0.3)' : 'rgba(255,255,255,0.05)',
              }}
            >
              <span style={{ fontWeight: 600 }}>{format.name || FORMAT_NAMES[format.format]}</span>
              {forcedFormat === format.format && <span style={{ marginLeft: 6, color: '#ffb454' }}>Зафиксирован</span>}
              {format.latency && <span style={{ display: 'block', opacity: 0.7 }}>{format.latency}</span>}
            </button>
          ))}
          <button type="button" style={overlayBtnStyle} onClick={() => {
            setShowFormatSelector(false)
            formatButtonRef.current?.focus()
            refreshFormats(true)
          }}>Автовыбор</button>
        </div>
      )}
    </div>
    </div>
  )
}
