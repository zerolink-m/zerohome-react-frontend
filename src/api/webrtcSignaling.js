// ZeroCams WebSocket messages are plain JSON, not CursedJSON envelopes.
export const WEBRTC_CLOSE = Object.freeze({ POLICY: 1008, UNAVAILABLE: 1011, RESTARTED: 1012 })

export function createWebRTCSignaling(send) {
  let answerSent = false
  const pendingIce = []
  const sendJson = message => send(JSON.stringify(message))

  return {
    answer(sdp) {
      sendJson({ type: 'answer', sdp })
      answerSent = true
      for (const message of pendingIce.splice(0)) sendJson(message)
    },
    ice(candidate) {
      // The browser also emits an empty string for end-of-generation; the
      // protocol uses null for end-of-gathering, emitted by the next null event.
      if (candidate && !candidate.candidate) return
      const message = {
        type: 'ice_candidate',
        candidate: candidate ? {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex,
          usernameFragment: candidate.usernameFragment,
        } : null,
      }
      if (answerSent) sendJson(message)
      else pendingIce.push(message)
    },
  }
}
