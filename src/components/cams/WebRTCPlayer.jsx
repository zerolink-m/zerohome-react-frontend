import { useEffect, useRef, useState } from 'react'
import { webrtcWsUrl, getIceServers } from '../../api/streaming'
import { getValidAccessToken } from '../../api/client'
import { selectServer, servers, serverSettings } from '../../api/endpoints'
import { createWebRTCSignaling, WEBRTC_CLOSE } from '../../api/webrtcSignaling'
import { debugLog } from '../../utils/debugLog'
import { createWebrtcTrace, shortSdp, describeCandidate, maskUrl } from '../../utils/webrtcDebug'
import { streamErrorDebug } from '../../utils/streamErrorDebug'
import { createVideoWatchdog, inboundVideo, selectWebrtcServer, sourceCloseReason, websocketFailure } from '../../utils/webrtcPlayback'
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
  const connectionOptionsRef = useRef(null)
  connectionOptionsRef.current = { reconnectServer, excludeServers }
  const [status, setStatus] = useState('connecting')
  const [errorMessage, setErrorMessage] = useState('')
  const [failedStage, setFailedStage] = useState(null)
  const [stage, setStage] = useState(0)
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
    setPolicyRejected(false)

    let cancelled = false
    let ws = null
    let pc = null
    let openingTimeout = null
    let connectionTimeout = null
    let selected = null
    let videoTrack = null
    let connectionEstablished = false
    let statsInterval = null
    let disconnectTimer = null
    let watchdog = null
    let inbound = null
    let statsPending = false
    let playing = false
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
    let firstFrameReady = false
    const videoEl = videoRef.current
    let frameCallback = null
    const frameCallbacks = typeof videoEl.requestVideoFrameCallback === 'function'
    const log = (event, fields = {}) => streamErrorDebug('webrtc', event, {
      camId, nodeIndex: servers.indexOf(selected), stage: ['setup', 'signaling', 'ice', 'video', 'playing'][stageRef.current],
      connectionState: pc?.connectionState, iceConnectionState: pc?.iceConnectionState,
      hidden: document.hidden, online: navigator.onLine, ...inbound, ...fields,
    })

    function checkReady() {
      if (cancelled || playing || !videoTrack || !connectionEstablished || !firstFrameReady) return
      playing = true
      bump(4)
      trace.summary()
      setStatus('playing')
      onPlaying?.(selected.address)
    }

    function markFirstFrame(src) {
      if (cancelled || !videoTrack || firstFrameReady) return
      firstFrameReady = true
      watchdog?.frame(performance.now())
      trace.log('первый кадр', src)
      checkReady()
    }

    function onFrame() {
      if (cancelled) return
      watchdog?.frame(performance.now())
      markFirstFrame('requestVideoFrameCallback')
      frameCallback = videoEl.requestVideoFrameCallback(onFrame)
    }

    const videoEvents = ['loadedmetadata', 'loadeddata', 'playing', 'waiting', 'stalled', 'error']
    function onVideoEvent(ev) {
      if (cancelled || !videoTrack) return
      trace.log(`video: ${ev.type}`)
      if (ev.type === 'error') {
        fail('Ошибка воспроизведения WebRTC', { reason: 'video_error', mediaErrorCode: videoEl.error?.code })
      } else if (!frameCallbacks && (ev.type === 'playing' || ev.type === 'loadeddata') && videoEl.videoWidth > 0) {
        markFirstFrame(ev.type)
      }
    }
    videoEvents.forEach(e => videoEl.addEventListener(e, onVideoEvent))
    const resetGrace = () => watchdog?.resume(performance.now())
    document.addEventListener('visibilitychange', resetGrace)

    function sampleVideo() {
      if (cancelled || document.hidden) return
      // Don't let a pending/rejected getStats() block the watchdog itself.
      if (!statsPending && pc.getStats) {
        statsPending = true
        pc.getStats().then(stats => {
          if (!cancelled) inbound = inboundVideo(stats)
        }).catch(() => {}).finally(() => { statsPending = false })
      }
      const quality = videoEl.getVideoPlaybackQuality?.()
      const presented = quality ? quality.totalVideoFrames - quality.droppedVideoFrames : videoEl.webkitDecodedFrameCount
      const { stale, staleMs } = watchdog.sample(performance.now(), { ...inbound, presented }, frameCallbacks)
      if (stale) fail(playing ? 'Видеопоток WebRTC завис' : 'Нет первого кадра WebRTC', {
        reason: playing ? 'stale_video' : 'first_frame_timeout', staleMs,
      })
    }

    const fail = (message, details) => {
      if (cancelled || failed) return
      failed = true
      log('failure', { reason: details?.reason ?? 'connection_error', wsCloseCode: details?.wsCloseCode,
        mediaErrorCode: details?.mediaErrorCode, staleMs: details?.staleMs })
      debugLog('webrtc', 'fail:', message)
      trace.log('ОШИБКА (fail)', { этап: stageRef.current, причина: message })
      setPolicyRejected(details?.wsCloseCode === WEBRTC_CLOSE.POLICY)
      setFailedStage(stageRef.current)
      setStatus('error')
      setErrorMessage(message)
      cleanup()
      onError?.(message, { serverAddress: selected?.address, wasPlaying: playing, ...details })
    }

    const cleanup = () => {
      if (cancelled) return
      trace.log('очистка попытки (cleanup)')
      clearTimeout(disconnectTimer)
      document.removeEventListener('visibilitychange', resetGrace)
      videoEvents.forEach((e) => videoEl.removeEventListener(e, onVideoEvent))
      if (frameCallback !== null) videoEl?.cancelVideoFrameCallback?.(frameCallback)
      trace.end()
      if (traceRef.current === trace) traceRef.current = null
      cancelled = true
      if (videoTrack) videoTrack.onended = null
      videoEl.srcObject = null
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
        selected = selectWebrtcServer({ servers, selectServer, failover: serverSettings.failover.enabled, reconnectServer, excludeServers })
        if (!selected) {
          fail('Нет доступного сервера WebRTC', { noWebsocketServer: true, reason: 'no_server' })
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
          if (event.track.kind !== 'video') return
          trace.log('ontrack', { kind: event.track.kind, streams: event.streams.length })
          if (videoTrack) videoTrack.onended = null
          videoTrack = event.track
          videoEl.srcObject = event.streams[0] ?? new MediaStream([event.track])
          if (frameCallbacks && frameCallback === null) frameCallback = videoEl.requestVideoFrameCallback(onFrame)
          event.track.onended = () => fail('Видеодорожка WebRTC завершена', { reason: 'track_ended' })
          checkReady()
        }

        function checkConnection() {
          if (cancelled) return
          const states = [pc.connectionState, pc.iceConnectionState]
          if (states.includes('failed')) {
            fail('WebRTC подключение не удалось', { reason: 'ice_failed' })
            return
          }
          if (states.includes('disconnected')) {
            connectionEstablished = false
            // ICE can transiently disconnect when changing networks.
            disconnectTimer ??= setTimeout(() => fail('WebRTC подключение разорвано', { reason: 'disconnected' }), 4000)
            return
          }
          const connected = pc.connectionState ? pc.connectionState === 'connected' : ['connected', 'completed'].includes(pc.iceConnectionState)
          if (!connected) return
          clearTimeout(disconnectTimer)
          disconnectTimer = null
          clearTimeout(connectionTimeout)
          connectionEstablished = true
          bump(3)
          if (!watchdog) {
            const now = performance.now()
            watchdog = createVideoWatchdog(now)
            if (firstFrameReady) watchdog.frame(now)
            statsInterval = setInterval(sampleVideo, 1000)
          }
          checkReady()
        }

        pc.onconnectionstatechange = () => {
          if (cancelled) return
          trace.log('connectionState', pc.connectionState)
          checkConnection()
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
          fail('Превышено время ожидания WebRTC соединения', { transportFailure: true, reason: 'ws_timeout' })
        }, connectTimeoutMs)
        const signaling = createWebRTCSignaling((message) => ws.send(message))

        ws.onopen = () => {
          if (cancelled) return
          clearTimeout(openingTimeout)
          openingTimeout = null
          connectionTimeout = setTimeout(() => {
            if (cancelled || pc.connectionState === 'connected') return
            trace.log('ТАЙМАУТ соединения WebRTC', { мс: WEBRTC_CONNECTION_TIMEOUT, этап: stageRef.current })
            fail(signalingError || 'Превышено время ожидания WebRTC соединения', { reason: 'negotiation_timeout' })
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
          const reason = sourceCloseReason(event.code)
          log('ws_close', { wsCloseCode: event.code, reason })
          if (reason) {
            const fallback = event.code === WEBRTC_CLOSE.RESTARTED ? 'Источник WebRTC перезапущен' : 'Источник WebRTC недоступен'
            fail(signalingError || fallback, { wsCloseCode: event.code, reason })
          } else if (event.code === WEBRTC_CLOSE.POLICY) {
            fail('Сервер отклонил подключение WebRTC', { wsCloseCode: event.code })
          } else {
            const failure = websocketFailure(event, {
              playing, mediaConnected: videoTrack && connectionEstablished, receivedSignalingError,
            })
            if (failure) fail(signalingError || 'Соединение закрыто', failure)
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
          checkConnection()
          if (cancelled) return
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

  const playing = status === 'playing'

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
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
        finished={playing}
        error={status === 'error' ? errorMessage : null}
        failedStage={failedStage}
        onRetry={policyRejected ? undefined : onRetry}
      />
    </div>
  )
}
