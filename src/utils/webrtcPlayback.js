import { WEBRTC_CLOSE } from '../api/webrtcSignaling.js'

export function sourceCloseReason(code) {
  if (code === WEBRTC_CLOSE.RESTARTED) return 'source_restart'
  if (code === WEBRTC_CLOSE.UNAVAILABLE) return 'source_unavailable'
  return null
}

// Restart and unavailable share one fast retry even if the server alternates
// codes before producing a frame. After that, auto mode tries another format.
export function sourceRetryFactor(code, attempt, forced) {
  if (!sourceCloseReason(code) || (!forced && attempt > 1)) return null
  return code === WEBRTC_CLOSE.UNAVAILABLE ? 4 : 1
}

// Reuse a working endpoint on reconnect, without bypassing pool health or pinning
// a backup after a higher-priority node recovers. New players still use normal RR.
export function selectWebrtcServer({ servers, selectServer, failover, reconnectServer, excludeServers }) {
  const previous = servers.find(s => s.address === reconnectServer && s.supported.includes('websocket'))
  if (!failover) return previous ?? selectServer('websocket')
  if (previous && !excludeServers?.has(previous.address)) {
    const first = selectServer('websocket', { exclude: excludeServers, advance: false })
    const others = new Set(servers.filter(s => s !== previous).map(s => s.address))
    if (first?.priority === previous.priority && selectServer('websocket', { exclude: others, advance: false })) return previous
  }
  return selectServer('websocket', { exclude: excludeServers })
}

// A lost signaling socket is not a failed upgrade. In particular, during a
// local outage the WS can close before the browser emits its offline event.
export function websocketFailure({ code, wasClean }, { playing, mediaConnected, receivedSignalingError }) {
  if (playing || mediaConnected) return null
  return { transportFailure: code === 1006 && !wasClean && !receivedSignalingError, wsCloseCode: code, reason: 'ws_closed' }
}

export function inboundVideo(stats) {
  let video
  stats?.forEach(report => {
    if (report.type !== 'inbound-rtp' || (report.kind ?? report.mediaType) !== 'video') return
    video ??= {}
    for (const key of ['framesDecoded', 'framesReceived', 'bytesReceived']) {
      if (Number.isFinite(report[key])) video[key] = (video[key] ?? 0) + report[key]
    }
  })
  return video
}

// A running media clock, incoming packets and even complete encoded frames do
// not mean that the decoder is producing video. Prefer decoded/presented frames.
export function createVideoWatchdog(now) {
  let lastProgress = now
  let previous = {}
  let hasFrame = false
  return {
    frame(time) {
      hasFrame = true
      lastProgress = time
    },
    resume(time) {
      lastProgress = time
    },
    sample(time, counters, hasFrameCallback) {
      const keys = ['framesDecoded', 'presented']
      if (!hasFrameCallback && !keys.some(key => Number.isFinite(counters[key]))) keys.push('framesReceived', 'bytesReceived')
      for (const key of keys) {
        if (!Number.isFinite(counters[key])) continue
        if (hasFrame && counters[key] > (previous[key] ?? 0)) lastProgress = time
        previous[key] = counters[key]
        if (key !== 'framesDecoded') break
      }
      const staleMs = Math.round(time - lastProgress)
      return { staleMs, stale: staleMs >= (hasFrame ? 8000 : 12000) }
    },
  }
}
