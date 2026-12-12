// Probe each configured HTTP node directly: health checks must not rotate the pool,
// carry session credentials, or change WebSocket availability.
export function startServerHealthChecks({ servers, intervalMs, timeoutMs, onHealthy, onUnhealthy,
  page = globalThis.document, browser = globalThis.window, fetcher = globalThis.fetch }) {
  const addresses = servers.filter(server => server.supported.includes('http')).map(server => server.address)
  const active = () => page.visibilityState !== 'hidden' && browser.navigator.onLine !== false
  let stopped = false
  let timer
  let round = null

  async function probe(address, signal) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(cancel, timeoutMs)
    let healthy = false
    let rateLimited = false
    try {
      const response = await fetcher(`${address}/health`, {
        signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
      })
      if (response.ok) {
        const body = await response.json()
        healthy = !controller.signal.aborted && body?.code === '000' && body.data?.status === 'ok'
      } else {
        // A shared rate limit does not identify a failed node.
        rateLimited = response.status === 429
        void response.body?.cancel().catch(() => {})
      }
    } catch { /* Network failure, timeout, or invalid health response. */ }
    finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
    if (!rateLimited && !signal.aborted && active()) (healthy ? onHealthy : onUnhealthy)(address, 'http')
  }

  function update() {
    clearTimeout(timer)
    if (!active()) {
      round?.abort()
      round = null
      return
    }
    if (stopped || round) return
    const controller = new AbortController()
    round = controller
    Promise.all(addresses.map(address => probe(address, controller.signal))).finally(() => {
      if (round !== controller) return
      round = null
      if (!stopped && active()) timer = setTimeout(update, intervalMs)
    })
  }

  page.addEventListener('visibilitychange', update)
  browser.addEventListener('online', update)
  browser.addEventListener('offline', update)
  update()
  return () => {
    stopped = true
    clearTimeout(timer)
    round?.abort()
    round = null
    page.removeEventListener('visibilitychange', update)
    browser.removeEventListener('online', update)
    browser.removeEventListener('offline', update)
  }
}
