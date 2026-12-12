import { useEffect, useRef, useState } from 'react'
import { webrtcWsUrl, getIceServers } from '../../api/streaming'
import { getValidAccessToken } from '../../api/client'
import { markServerFailed, selectServer, servers, serverSettings } from '../../api/endpoints'
import { createWebRTCSignaling, WEBRTC_CLOSE } from '../../api/webrtcSignaling'
import { debugLog } from '../../utils/debugLog'
import { createWebrtcTrace, shortSdp, describeCandidate, maskUrl } from '../../utils/webrtcDebug'
import VideoControls from './VideoControls'
import StreamStages from './StreamStages'

// WebRTC player для ultra low latency стриминга
const WEBRTC_CONNECTION_TIMEOUT = 15000 // ICE/сигналинг после открытия WebSocket

// Реальные этапы подключения (индекс = stage):
// 0 — запрос стрима (ICE-серверы, создание WebSocket), 1 — сигналинг (WebSocket открыт, ждём offer/answer),
// 2 — ICE-соединение (answer отправлен, идёт установка соединения), 3 — получение видео (соединение
// установлено, ждём первый кадр), 4 — готово.
const WEBRTC_STEPS = ['Запрос стрима', 'Сигналинг (offer/answer)', 'ICE-соединение', 'Получение видео', 'Готово']

export default function WebRTCPlayer({ camId, authToken, onError, onPlaying, onRetry, reconnectServer, excludeServers }) {
  const videoRef = useRef(null)
  const pendingStreamRef = useRef(null)
  const connectionOptionsRef = useRef(null)
  connectionOptionsRef.current = { reconnectServer, excludeServers }
  const [status, setStatus] = useState('connecting')
  const [errorMessage, setErrorMessage] = useState('')
  const [failedStage, setFailedStage] = useState(null)
  const [stage, setStage] = useState(0)
  const [firstFrame, setFirstFrame] = useState(false)
  const [policyRejected, setPolicyRejected] = useState(false)
  const stageRef = useRef(0)
  const traceRef = useRef(null) // отладочная трасса текущей попытки (WEBRTC_DEBUG)
  // Этап только растёт; ref нужен, чтобы зафиксировать упавший этап в fail().
  const bump = (n) => {
    if (n > stageRef.current) {
      stageRef.current = n
      setStage(n)
      traceRef.current?.stage(n, WEBRTC_STEPS[n])
    }
  }

  useEffect(() => {
    if (!camId) return

    stageRef.current = 0
    setStage(0)
    setStatus('connecting')
    setErrorMessage('')
    setFailedStage(null)
    setFirstFrame(false)
    setPolicyRejected(false)

    let cancelled = false
    let ws = null
    let pc = null
    let openingTimeout = null
    let connectionTimeout = null
    let selected = null
    let trackReceived = false
    let connectionEstablished = false
    let statsInterval = null
    let failed = false
    let signalingError = null
    let receivedSignalingError = false

    // Отладочная трасса таймингов (no-op, если WEBRTC_DEBUG выключен)
    const trace = createWebrtcTrace(`cam=${camId}`)
    traceRef.current = trace
    trace.log('старт попытки', { camId, формат: 'webrtc' })
    trace.stage(0, WEBRTC_STEPS[0])
    let tWsOpen = 0
    let firstMsgLogged = false
    let firstFrameLogged = false
    const videoEl = videoRef.current
    let frameCallback = null
    const videoEvents = ['loadedmetadata', 'loadeddata', 'playing', 'waiting', 'stalled', 'error']
    const onVideoEvent = (ev) => {
      if (cancelled) return
      if (ev.type === 'error') {
        const err = videoEl?.error
        trace.log('video: error', err ? { code: err.code, message: err.message } : undefined)
      } else {
        trace.log(`video: ${ev.type}`)
      }
      if (ev.type === 'playing' || ev.type === 'loadeddata') markFirstFrame('событие ' + ev.type)
    }
    function markFirstFrame(src) {
      if (firstFrameLogged) return
      firstFrameLogged = true
      trace.log('первый кадр', src)
      trace.stage(4, WEBRTC_STEPS[4])
      trace.summary()
    }
    if (trace.enabled && videoEl) {
      videoEvents.forEach((e) => videoEl.addEventListener(e, onVideoEvent))
      if (typeof videoEl.requestVideoFrameCallback === 'function') {
        frameCallback = videoEl.requestVideoFrameCallback(() => {
          frameCallback = null
          if (!cancelled) markFirstFrame('requestVideoFrameCallback')
        })
      }
    }

    const checkReady = () => {
      if (trackReceived && connectionEstablished && !cancelled) {
        debugLog('webrtc', 'checkReady: both conditions met, setting status to playing')
        setStatus('playing')
        if (onPlaying) onPlaying()

        // Запускаем периодический сбор статистики
        if (pc && !statsInterval) {
          statsInterval = setInterval(async () => {
            if (cancelled || !pc) return
            try {
              const stats = await pc.getStats()
              const inboundStats = []
              stats.forEach(report => {
                if (report.type === 'inbound-rtp' && report.kind === 'video') {
                  inboundStats.push({
                    bytesReceived: report.bytesReceived,
                    packetsReceived: report.packetsReceived,
                    packetsLost: report.packetsLost,
                    framesReceived: report.framesReceived,
                    framesDecoded: report.framesDecoded,
                    framesDropped: report.framesDropped,
                    jitter: report.jitter
                  })
                }
              })
              if (inboundStats.length > 0) {
                debugLog('webrtc', 'stats', { inbound: inboundStats[0] })
              }
            } catch (e) {
              debugLog('webrtc', 'failed to get stats', { error: e.message })
            }
          }, 5000) // каждые 5 секунд
        }
      } else {
        debugLog('webrtc', 'checkReady: conditions not met', {
          trackReceived,
          connectionEstablished,
          cancelled
        })
      }
    }

    const fail = (message, details) => {
      if (cancelled || failed) return
      failed = true
      debugLog('webrtc', 'fail:', message)
      trace.log('ОШИБКА (fail)', { этап: stageRef.current, причина: message })
      setPolicyRejected(details?.wsCloseCode === WEBRTC_CLOSE.POLICY)
      setFailedStage(stageRef.current)
      setStatus('error')
      setErrorMessage(message)
      cleanup()
      onError?.(message, { serverAddress: selected?.address, ...details })
    }

    const cleanup = () => {
      if (cancelled) return
      trace.log('очистка попытки (cleanup)')
      if (trace.enabled && videoEl) videoEvents.forEach((e) => videoEl.removeEventListener(e, onVideoEvent))
      if (frameCallback !== null) videoEl?.cancelVideoFrameCallback?.(frameCallback)
      trace.end()
      if (traceRef.current === trace) traceRef.current = null
      cancelled = true
      pendingStreamRef.current = null
      if (videoEl) videoEl.srcObject = null
      clearTimeout(openingTimeout)
      clearTimeout(connectionTimeout)
      openingTimeout = connectionTimeout = null
      if (statsInterval) {
        clearInterval(statsInterval)
        statsInterval = null
      }
      if (ws) {
        ws.close()
        ws = null
      }
      if (pc) {
        pc.close()
        pc = null
      }
    }

    async function start() {
      try {
        if (typeof WebSocket !== 'function' || typeof RTCPeerConnection !== 'function') {
          fail('Браузер не поддерживает WebRTC')
          return
        }
        // With failover off, independent players still round-robin, but retries stay on their original node.
        const { reconnectServer, excludeServers } = connectionOptionsRef.current
        selected = serverSettings.failover.enabled
          ? selectServer('websocket', { exclude: excludeServers })
          : servers.find(server => server.address === reconnectServer && server.supported.includes('websocket')) ?? selectServer('websocket')
        if (!selected) {
          fail('Нет доступного сервера WebRTC', { noWebsocketServer: true })
          return
        }
        const token = authToken || await getValidAccessToken()
        if (cancelled) return
        const wsUrl = webrtcWsUrl(camId, token, selected.address)
        const httpBase = selected.supported.includes('http') ? selected.address : undefined
        trace.log('запрос ICE-серверов: старт')
        const tIce = performance.now()
        const iceServers = await getIceServers(token, httpBase)
        if (cancelled) return
        trace.log('запрос ICE-серверов: готово', {
          мс: Math.round(performance.now() - tIce),
          серверов: iceServers?.length,
          urls: (iceServers || []).map((x) => x.urls),
        })

        debugLog('webrtc', 'starting', { wsUrl: maskUrl(wsUrl), iceServerCount: iceServers.length })

        try {
          pc = new RTCPeerConnection({ iceServers })
        } catch (e) {
          debugLog('webrtc', 'RTCPeerConnection creation failed', {
            error: e.message,
            name: e.name,
            stack: e.stack
          })
          fail(`Ошибка создания RTCPeerConnection: ${e.message}`)
          return
        }

        trace.log('RTCPeerConnection создан')

        // Handle incoming video track
        pc.ontrack = (event) => {
          if (cancelled) return
          trace.log('ontrack', { kind: event.track?.kind, streams: event.streams.length })
          debugLog('webrtc', 'received track', {
            streams: event.streams.length,
            hasVideoRef: !!videoRef.current,
            hasStream: !!event.streams[0],
            trackReceived: trackReceived,
            connectionEstablished: connectionEstablished,
            connectionState: pc.connectionState,
            iceConnectionState: pc.iceConnectionState,
            iceGatheringState: pc.iceGatheringState,
            signalingState: pc.signalingState
          })

          if (event.streams[0]) {
            if (videoRef.current) {
              // videoRef уже готов — присваиваем сразу
              videoRef.current.srcObject = event.streams[0]
              trackReceived = true
              setStatus('negotiating')
              debugLog('webrtc', 'track assigned to video element immediately', {
                trackReceived,
                connectionEstablished,
                willCallOnPlaying: trackReceived && connectionEstablished
              })
              checkReady()
            } else {
              // videoRef ещё не готов — сохраняем стрим для присвоения позже
              pendingStreamRef.current = event.streams[0]
              trackReceived = true
              setStatus('negotiating')
              debugLog('webrtc', 'track saved as pending (videoRef not ready yet)', {
                trackReceived,
                connectionEstablished,
                willCallOnPlaying: trackReceived && connectionEstablished
              })
              checkReady()
            }
          } else {
            debugLog('webrtc', 'track event has no streams', { event })
          }
        }

        // Handle connection state changes
        pc.onconnectionstatechange = () => {
          if (cancelled) return
          trace.log('connectionState', pc.connectionState)
          debugLog('webrtc', 'connection state changed', {
            state: pc.connectionState,
            iceConnectionState: pc.iceConnectionState,
            iceGatheringState: pc.iceGatheringState,
            signalingState: pc.signalingState,
            trackReceived: trackReceived,
            connectionEstablished: connectionEstablished
          })
          if (pc.connectionState === 'connected') {
            if (connectionTimeout) {
              clearTimeout(connectionTimeout)
              connectionTimeout = null
            }
            connectionEstablished = true
            bump(3)
            debugLog('webrtc', 'calling checkReady after connected', {
              trackReceived,
              connectionEstablished,
              willCallOnPlaying: trackReceived && connectionEstablished
            })
            checkReady()
          } else if (pc.connectionState === 'failed') {
            fail('WebRTC подключение не удалось')
          } else if (pc.connectionState === 'disconnected') {
            fail('WebRTC подключение разорвано')
          }
        }

        debugLog('webrtc', 'connecting to signaling server', { wsUrl: maskUrl(wsUrl) })

        try {
          trace.log('создание WebSocket', maskUrl(wsUrl))
          ws = new WebSocket(wsUrl)
        } catch (e) {
          trace.log('WebSocket: исключение при создании', e.message)
          debugLog('webrtc', 'WebSocket creation failed', {
            error: e.message,
            name: e.name,
            stack: e.stack,
            wsUrl: maskUrl(wsUrl)
          })
          fail(`Ошибка создания WebSocket: ${e.message}`)
          return
        }

        const { connectTimeoutMs } = serverSettings.websocket
        openingTimeout = setTimeout(() => {
          if (cancelled || ws.readyState === WebSocket.OPEN) return
          trace.log('ТАЙМАУТ открытия WebSocket', { мс: connectTimeoutMs })
          fail('Превышено время ожидания WebRTC соединения', { transportFailure: true })
        }, connectTimeoutMs)
        const signaling = createWebRTCSignaling((message) => ws.send(message))

        ws.onopen = () => {
          if (cancelled) return
          clearTimeout(openingTimeout)
          openingTimeout = null
          connectionTimeout = setTimeout(() => {
            if (cancelled || pc.connectionState === 'connected') return
            trace.log('ТАЙМАУТ соединения WebRTC', { мс: WEBRTC_CONNECTION_TIMEOUT, этап: stageRef.current })
            fail(signalingError || 'Превышено время ожидания WebRTC соединения')
          }, WEBRTC_CONNECTION_TIMEOUT)
          debugLog('webrtc', 'websocket connected')
          tWsOpen = performance.now()
          trace.log('ws.onopen')
          bump(1)
          setStatus('negotiating')
        }

        ws.onmessage = async (event) => {
          if (cancelled) return
          try {
            const msg = JSON.parse(event.data)
            if (trace.enabled) {
              if (!firstMsgLogged) {
                firstMsgLogged = true
                trace.log('ожидание первого сообщения от сервера (после ws.onopen)', { мс: Math.round(performance.now() - tWsOpen) })
              }
              const brief = msg.type === 'offer' || msg.type === 'answer'
                ? shortSdp(msg.sdp)
                : msg.type === 'ice_candidate' || msg.type === 'candidate'
                  ? String(msg.candidate || '').slice(0, 200)
                  : JSON.stringify(msg).slice(0, 200)
              trace.log(`ws сообщение <- ${msg.type}`, brief)
            }
            debugLog('webrtc', 'received message', { type: msg.type, msg })

            if (msg.type === 'offer') {
              // Server sends offer first (server-side offer protocol)
              debugLog('webrtc', 'received offer from server, creating answer')
              try {
                let t = performance.now()
                trace.log('setRemoteDescription(offer): старт')
                await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp })
                if (cancelled) return
                trace.log('setRemoteDescription(offer): готово', { мс: Math.round(performance.now() - t) })
                debugLog('webrtc', 'remote description (offer) set successfully')

                t = performance.now()
                trace.log('createAnswer: старт')
                const answer = await pc.createAnswer()
                if (cancelled) return
                trace.log('createAnswer: готово', { мс: Math.round(performance.now() - t) })
                t = performance.now()
                trace.log('setLocalDescription(answer): старт')
                await pc.setLocalDescription(answer)
                if (cancelled) return
                trace.log('setLocalDescription(answer): готово', { мс: Math.round(performance.now() - t) })
                debugLog('webrtc', 'sending answer to server')
                bump(2)

                if (cancelled || ws.readyState !== WebSocket.OPEN) return
                signaling.answer(answer.sdp)
                trace.log('ws сообщение -> answer', shortSdp(answer.sdp))
              } catch (e) {
                debugLog('webrtc', 'answer creation failed', {
                  error: e.message,
                  name: e.name,
                  stack: e.stack
                })
                fail(`Ошибка создания answer: ${e.message}`)
              }
            } else if (msg.type === 'error') {
              debugLog('webrtc', 'server error received', { message: msg.message })
              // Ошибка ICE может быть нефатальной. При закрытии используем код и сообщение сервера.
              receivedSignalingError = true
              signalingError = msg.message
            }
          } catch (e) {
            debugLog('webrtc', 'error handling message', {
              error: e.message,
              name: e.name,
              stack: e.stack,
              data: event.data
            })
            fail(`Ошибка обработки сигналов WebRTC: ${e.message}`)
          }
        }

        ws.onerror = (error) => {
          if (cancelled) return
          trace.log('ws.onerror', { readyState: ws?.readyState })
          debugLog('webrtc', 'websocket error', {
            error,
            readyState: ws?.readyState,
            url: ws ? maskUrl(ws.url) : null
          })
          // Следующее событие close содержит причину завершения.
        }

        ws.onclose = (event) => {
          trace.log('ws.onclose', { code: event.code, reason: event.reason, wasClean: event.wasClean, cancelled })
          if (cancelled) return
          debugLog('webrtc', 'websocket closed', { code: event.code })
          if (event.code === WEBRTC_CLOSE.RESTARTED || event.code === WEBRTC_CLOSE.UNAVAILABLE) {
            const fallback = event.code === WEBRTC_CLOSE.RESTARTED ? 'Источник WebRTC перезапущен' : 'Источник WebRTC недоступен'
            fail(signalingError || fallback, { wsCloseCode: event.code })
          } else if (event.code === WEBRTC_CLOSE.POLICY) {
            fail('Сервер отклонил подключение WebRTC', { wsCloseCode: event.code })
          } else {
            // Code 1006 is also used for opaque upgrade failures; browsers do not expose HTTP status here.
            const transportFailure = event.code === 1006 && !event.wasClean && !receivedSignalingError
            if (transportFailure && trackReceived && connectionEstablished) {
              // Existing media can keep playing even after losing its signaling socket.
              if (serverSettings.failover.enabled) markServerFailed(selected.address, 'websocket')
            } else if (!(trackReceived && connectionEstablished)) {
              fail(signalingError || 'Соединение закрыто', { transportFailure, wsCloseCode: event.code })
            }
          }
        }

        pc.onicecandidate = (event) => {
          if (cancelled || !ws || ws.readyState !== WebSocket.OPEN) return
          trace.log(event.candidate ? 'локальный ICE-кандидат' : 'сбор ICE-кандидатов завершён', describeCandidate(event.candidate))
          signaling.ice(event.candidate)
        }

        // ICE connection state changes
        pc.oniceconnectionstatechange = () => {
          if (cancelled) return
          trace.log('iceConnectionState', pc.iceConnectionState)
          debugLog('webrtc', 'ice connection state changed', {
            iceConnectionState: pc.iceConnectionState,
            connectionState: pc.connectionState
          })
        }

        // ICE gathering state changes
        pc.onicegatheringstatechange = () => {
          if (cancelled) return
          trace.log('iceGatheringState', pc.iceGatheringState)
          debugLog('webrtc', 'ice gathering state changed', {
            iceGatheringState: pc.iceGatheringState
          })
        }

        // Signaling state changes
        pc.onsignalingstatechange = () => {
          if (cancelled) return
          trace.log('signalingState', pc.signalingState)
          debugLog('webrtc', 'signaling state changed', {
            signalingState: pc.signalingState
          })
        }

      } catch (e) {
        trace.log('исключение инициализации', e.message)
        debugLog('webrtc', 'initialization error', {
          error: e.message,
          name: e.name,
          stack: e.stack,
          fullError: e
        })
        fail(`Не удалось инициализировать WebRTC: ${e.message}`)
      }
    }

    start()

    return cleanup
  }, [camId, authToken, onError, onPlaying])

  // Отдельный эффект для присвоения pendingStream когда videoRef становится доступен
  useEffect(() => {
    if (videoRef.current && pendingStreamRef.current) {
      debugLog('webrtc', 'assigning pending stream to video element', {
        hadPendingStream: !!pendingStreamRef.current
      })
      videoRef.current.srcObject = pendingStreamRef.current
      pendingStreamRef.current = null
    }
  })

  const playing = status === 'playing'

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onPlaying={() => setFirstFrame(true)}
        onLoadedData={() => setFirstFrame(true)}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
        }}
      />
      {playing && <VideoControls videoRef={videoRef} />}
      <StreamStages
        steps={WEBRTC_STEPS}
        stage={stage}
        finished={playing && firstFrame}
        error={status === 'error' ? errorMessage : null}
        failedStage={failedStage}
        onRetry={policyRejected ? undefined : onRetry}
      />
    </div>
  )
}
