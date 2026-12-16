import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { parseServers } from '../src/utils/serverPool.js'
import { createImageQueue } from '../src/api/imageQueue.js'

test('visible duplicate gets priority when a snapshot slot opens', async () => {
  const enqueue = createImageQueue(() => 1)
  const pending = Promise.withResolvers()
  const calls = []
  const first = enqueue('first', null, () => pending.promise)
  const background = enqueue('below', null, () => calls.push('below'), () => false)
  const duplicate = enqueue('same', null, () => calls.push('same'), () => false)
  const visible = enqueue('same', null, () => assert.fail('duplicate request'), () => true)
  pending.resolve()
  await Promise.all([first, background, duplicate, visible])
  assert.deepEqual(calls, ['same', 'below'])
})

const hosts = ['https://primary.example.test', 'https://backup.example.test']
const flush = () => new Promise(resolve => setImmediate(resolve))
const ok = () => Response.json({ code: '000', data: { status: 'ok' } })
const image = () => new Response('jpeg', { headers: { 'Content-Type': 'image/jpeg' } })
const failure = () => new Response('gateway', { status: 503 })

async function fixture(t, fetcher) {
  const browser = Object.assign(new EventTarget(), { navigator: { onLine: true }, matchMedia: () => ({ matches: false }) })
  globalThis.window = browser
  t.after(() => { delete globalThis.window })
  const events = []
  browser.addEventListener('zc:network-recovered', e => events.push(e))
  const config = parseServers(JSON.stringify({ strategy: 'round-robin',
    servers: hosts.map((address, priority) => ({ address, priority })),
    failover: { requestTimeoutMs: 5000, cooldownMs: 30000 },
  }))
  const vite = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }, define: { __SERVERS__: JSON.stringify(config) } })
  t.after(() => vite.close())
  const client = await vite.ssrLoadModule('/src/api/client.js')
  const pool = await vite.ssrLoadModule('/src/api/endpoints.js')
  const health = await vite.ssrLoadModule('/src/utils/serverHealth.js')
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, init) => {
    calls.push(url)
    return fetcher(url, init)
  })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  return { ...client, pool, health, events, browser, calls }
}

test('exhaustion shares one bounded probe round; aborting a waiter leaves the others intact', async t => {
  let healthy = false, release
  const f = await fixture(t, url => {
    if (url.endsWith('/health')) return url.startsWith(hosts[0]) ? new Promise(resolve => { release = resolve }) : failure()
    return healthy ? ok() : failure()
  })
  await assert.rejects(f.request('/cams'), { httpStatus: 503 })
  assert.equal(f.pool.hasAvailableServer('http'), false)
  const controller = new AbortController()
  const cancelled = assert.rejects(f.request('/users', { signal: controller.signal }), { name: 'AbortError' })
  const reads = Promise.all([f.request('/switches'), f.request('/cams')])
  await flush()
  controller.abort()
  await cancelled
  assert.equal(f.events.length, 0)
  assert.equal(f.calls.length, 4)
  healthy = true
  release(ok())
  await reads
  await f.request('/cams')
  assert.equal(f.events.length, 1)
  assert.equal(f.calls.length, 7)
  assert.equal(f.pool.getBaseUrl(), hosts[0])
})

test('a stalled keepalive cannot hide a fresh outage after its healthy node already answered', async t => {
  let primaryChecks = 0, staleSignal
  const f = await fixture(t, (url, { signal }) => {
    if (!url.endsWith('/health')) return ok()
    if (url.startsWith(hosts[0])) {
      primaryChecks++
      return ok()
    }
    if (primaryChecks > 1) return failure()
    staleSignal = signal
    return new Promise(() => {})
  })
  const stop = f.health.startServerHealthChecks({ servers: f.pool.servers, browser: f.browser,
    page: new EventTarget(), intervalMs: 30000, timeoutMs: 3000,
    onHealthy: f.pool.markServerRecovered, onUnhealthy: f.pool.markServerFailed })
  t.after(stop)
  await flush()
  for (const address of hosts) f.pool.markServerFailed(address, 'http')
  await Promise.all([f.request('/cams'), f.request('/switches')])
  assert.equal(staleSignal.aborted, true)
  assert.equal(primaryChecks, 2)
  assert.equal(f.events.length, 1)
})

test('offline does not quarantine hosts; online shares keepalive and waits for real health', async t => {
  let healthy = false
  const f = await fixture(t, () => healthy ? ok() : new Response('<html>portal</html>'))
  f.browser.navigator.onLine = false
  f.browser.dispatchEvent(new Event('offline'))
  await assert.rejects(f.request('/cams'), { httpStatus: 0 })
  assert.equal(f.calls.length, 0)
  assert.equal(f.pool.getBaseUrl(), hosts[0])
  f.browser.navigator.onLine = true
  f.browser.dispatchEvent(new Event('online'))
  const stop = f.health.startServerHealthChecks({ servers: f.pool.servers, browser: f.browser,
    page: new EventTarget(), intervalMs: 30000, timeoutMs: 3000,
    onHealthy: f.pool.markServerRecovered, onUnhealthy: f.pool.markServerFailed })
  t.after(stop)
  await flush()
  assert.equal(f.calls.length, 2)
  assert.equal(f.events.length, 0)
  assert.equal(f.pool.hasAvailableServer('http'), false)
  healthy = true
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(f.events.length, 1)
  assert.equal(f.pool.hasAvailableServer('http'), true)
})

test('isolated media cooldown and persistent route failures cannot cause an event loop', async t => {
  const f = await fixture(t, url => url.endsWith('/health') ? ok() : failure())
  f.pool.markMediaServerFailed(hosts[0])
  assert.equal(f.pool.chooseMediaServer(), hosts[1])
  assert.equal(f.pool.getBaseUrl(), hosts[0])
  t.mock.timers.tick(500)
  await flush()
  assert.equal(f.events.length, 1)
  for (let i = 0; i < 3; i++) {
    await assert.rejects(f.request('/cams'), { httpStatus: 503 })
    t.mock.timers.tick(500)
    await flush()
    assert.equal(f.pool.getBaseUrl(), hosts[0])
  }
  assert.equal(f.events.length, 1)
})

test('UI retries back off and stop on a broken route; real read success rearms recovery', async t => {
  let working = false
  const f = await fixture(t, url => url.endsWith('/health') || working ? ok() : failure())
  f.browser.addEventListener('zc:network-recovered', () => { void f.request('/cams').catch(() => {}) })
  await assert.rejects(f.request('/cams'))
  for (const delay of [500, 500, 1500, 500, 4500, 500, 10000]) {
    t.mock.timers.tick(delay)
    await flush()
  }
  assert.equal(f.events.length, 3)
  assert.equal(f.calls.filter(url => url.endsWith('/cams')).length, 8)
  working = true
  await f.request('/cams')
  working = false
  await assert.rejects(f.request('/cams'))
  working = true
  t.mock.timers.tick(500)
  await flush()
  assert.equal(f.events.length, 4)
})

test('a broken image grid shares three bounded recovery rounds without quarantining the API', async t => {
  const f = await fixture(t, url => {
    if (url.endsWith('/cams') || url.endsWith('/health')) return ok()
    throw new TypeError('network failure')
  })
  const grid = () => Promise.all(Array.from({ length: 15 }, (_, i) =>
    assert.rejects(f.fetchAuthorizedBlob(`/cams/${i}/snapshot`, { expectImage: true }))))
  await grid()
  await assert.rejects(f.fetchAuthorizedBlob('/motion_events/7/photo'))
  assert.equal(f.events.length, 0)
  await f.request('/cams')
  assert.equal(f.calls.at(-1), `${hosts[0]}/cams`)
  for (const [i, delay] of [500, 2000, 5000].entries()) {
    t.mock.timers.tick(delay - 1)
    await flush()
    assert.equal(f.events.length, i)
    t.mock.timers.tick(1)
    await flush()
    assert.equal(f.events.length, i + 1)
    await grid()
  }
  t.mock.timers.tick(10000)
  await flush()
  assert.equal(f.events.length, 3)
  assert.equal(f.calls.filter(url => url.endsWith('/health')).length, 6)
})

test('image-only outage lasting 2.9s recovers without another browser or API event', async t => {
  const f = await fixture(t, url => url.endsWith('/health') ? ok() : Date.now() - epoch >= 2900 ? image() : failure())
  const epoch = Date.now()
  let loaded = 0
  const refresh = () => f.fetchAuthorizedBlob('/cams/7/snapshot', { expectImage: true }).then(() => { loaded++ }, () => {})
  f.browser.addEventListener('zc:network-recovered', refresh)
  await refresh()
  for (const delay of [500, 2000, 5000, 10000]) {
    t.mock.timers.tick(delay)
    await flush()
  }
  assert.equal(loaded, 1)
  assert.equal(f.events.length, 3)
  assert.equal(f.calls.filter(url => url.endsWith('/health')).length, 6)
})

test('camera API rejection, cancelled image and failed pinned ICE never quarantine or signal recovery', async t => {
  const f = await fixture(t, url => {
    if (url.endsWith('/ice')) throw new TypeError('network failure')
    if (url.endsWith('/photo')) return new Promise(() => {})
    return Response.json({ code: '332' }, { status: 500 })
  })
  await assert.rejects(f.request('/webrtc/ice', { base: hosts[0] }), { httpStatus: 0 })
  await assert.rejects(f.fetchAuthorizedBlob('/cams/7/snapshot', { expectImage: true }), { code: '332' })
  const controller = new AbortController()
  const photo = assert.rejects(f.fetchAuthorizedBlob('/motion_events/7/photo', { signal: controller.signal }), { name: 'AbortError' })
  await flush()
  controller.abort()
  await photo
  t.mock.timers.tick(5000)
  await flush()
  assert.equal(f.pool.getBaseUrl(), hosts[0])
  assert.equal(f.calls.length, 3)
  assert.equal(f.events.length, 0)
})

test('login gets a longer deadline, but a timeout never replays the write; 429 stays local', async t => {
  let attempt
  const f = await fixture(t, (url, { signal }) => {
    if (url.endsWith('/health')) return ok()
    if (url.endsWith('/cams')) return new Response('slow down', { status: 429 })
    attempt = signal
    return new Promise(() => {})
  })
  await assert.rejects(f.request('/cams'), { httpStatus: 429 })
  assert.equal(f.pool.getBaseUrl(), hosts[0])
  const login = assert.rejects(f.request('/auth/login', { auth: false, method: 'POST' }), { httpStatus: 0 })
  await flush()
  t.mock.timers.tick(6400)
  assert.equal(attempt.aborted, false)
  t.mock.timers.tick(5600)
  await login
  assert.equal(attempt.aborted, true)
  t.mock.timers.tick(500)
  await flush()
  assert.equal(f.calls.filter(url => url.endsWith('/auth/login')).length, 1)
  assert.equal(f.events.length, 1)
})

test('snapshots coalesce, isolate cancellation, and use a distinct limit from ranged event photos', async t => {
  const pending = []
  const f = await fixture(t, (url, { signal }) => new Promise(resolve => pending.push({ signal, resolve })))
  const snap = (id, signal) => f.fetchAuthorizedBlob(`/cams/${id}/snapshot`, { expectImage: true, signal })
  const controller = new AbortController(), queued = new AbortController()
  const cancelled = assert.rejects(snap(1, controller.signal), { name: 'AbortError' })
  const reads = [1, 2, 3, 4, 5, 6].map(id => snap(id))
  const skipped = assert.rejects(snap(7, queued.signal), { name: 'AbortError' })
  for (let i = 0; i < 4; i++) reads.push(f.fetchAuthorizedBlob('/motion_events/7/photo', { range: `bytes=${i}-` }))
  await flush()
  assert.equal(pending.length, 8)
  controller.abort()
  queued.abort()
  await Promise.all([cancelled, skipped])
  t.mock.timers.tick(6400)
  assert.ok(pending.every(p => !p.signal.aborted))
  pending.forEach(p => p.resolve(image()))
  await flush()
  assert.equal(pending.length, 10)
  pending.slice(8).forEach(p => p.resolve(image()))
  await Promise.all(reads)
  assert.equal(f.calls.filter(url => url.endsWith('/1/snapshot')).length, 1)
  assert.ok(!f.calls.some(url => url.endsWith('/7/snapshot')))
})
