import { hasAvailableServer, subscribeHost } from './endpoints'

// HTTP /config can't establish WebSocket availability. Use the configured pool and
// actual signaling failures; reevaluate periodically so cooled-down nodes can rejoin.
export function checkWebRTCAvailability() {
  return hasAvailableServer('websocket')
}

export function subscribeToWebRTCChanges(callback) {
  let previous = checkWebRTCAvailability()
  const check = () => {
    const next = checkWebRTCAvailability()
    if (previous !== next) {
      previous = next
      callback(next)
    }
  }
  const unsubscribe = subscribeHost(check)
  const interval = setInterval(check, 5000)
  return () => { clearInterval(interval); unsubscribe() }
}
