// Keepalive and on-demand recovery share a round for the same configured pool.
const rounds = new WeakMap()

async function probe(address, signal, timeoutMs, fetcher) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, timeoutMs)
  async function check() {
    const response = await fetcher(`${address}/health`, {
      signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return response.status === 429 ? null : false
    }
    const body = await response.json()
    return body?.code === '000' && body.data?.status === 'ok'
  }
  try {
    // Bound body parsing even if the reader ignores fetch cancellation.
    const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(false), { once: true }))
    return await Promise.race([check(), aborted])
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
  }
}

export function cancelHealthRound(servers) {
  rounds.get(servers)?.controller.abort()
  rounds.delete(servers)
}

export function checkServerHealth({ servers, timeoutMs, onHealthy, onUnhealthy, recovery = false,
  page = globalThis.document, browser = globalThis.window, fetcher = globalThis.fetch }) {
  const current = rounds.get(servers)
  if (recovery && current?.confirmed) {
    // Its success predates the failure. Don't wait for a straggler or replay stale health.
    cancelHealthRound(servers)
    onUnhealthy ??= current.onUnhealthy
  } else if (current) {
    // Keepalive may join a recovery-only round on the same online event.
    current.onUnhealthy ??= onUnhealthy
    return current.done
  }
  const controller = new AbortController()
  const round = { controller, onUnhealthy, confirmed: false }
  const { signal } = controller
  const checks = servers.filter(server => server.supported.includes('http')).map(async ({ address }) => {
    const healthy = await probe(address, signal, timeoutMs, fetcher)
    if (signal.aborted || page?.visibilityState === 'hidden' || browser?.navigator?.onLine === false || healthy == null) return
    if (healthy) {
      round.confirmed = true
      onHealthy(address, 'http')
    } else round.onUnhealthy?.(address, 'http')
  })
  round.done = Promise.all(checks).then(() => round.confirmed).finally(() => {
    if (rounds.get(servers) === round) rounds.delete(servers)
  })
  rounds.set(servers, round)
  return round.done
}

export function startServerHealthChecks(options) {
  const { servers, intervalMs, page = globalThis.document, browser = globalThis.window } = options
  const active = () => page.visibilityState !== 'hidden' && browser.navigator.onLine !== false
  let stopped = false
  let timer
  let round = null

  function update() {
    clearTimeout(timer)
    if (!active()) {
      cancelHealthRound(servers)
      round = null
      return
    }
    if (stopped || round) return
    const current = checkServerHealth(options)
    round = current
    current.finally(() => {
      if (round !== current) return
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
    if (round) cancelHealthRound(servers)
    round = null
    page.removeEventListener('visibilitychange', update)
    browser.removeEventListener('online', update)
    browser.removeEventListener('offline', update)
  }
}
