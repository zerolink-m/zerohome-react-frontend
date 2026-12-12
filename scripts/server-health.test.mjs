import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startServerHealthChecks } from '../src/utils/serverHealth.js'
import { createServerPool } from '../src/utils/serverPool.js'

const A = 'https://primary.example.test/v1'
const B = 'https://backup.example.test/v1'
const servers = [
  { address: A, supported: ['http', 'websocket'] },
  { address: B, supported: ['http'] },
  { address: 'https://socket.example.test/v1', supported: ['websocket'] },
]
const ok = () => Response.json({ code: '000', data: { status: 'ok' } })
const flush = () => new Promise(resolve => setImmediate(resolve))

function fixture(fetcher, options = {}) {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const browser = Object.assign(new EventTarget(), { navigator: { onLine: true } })
  const calls = []
  const changes = []
  const stop = startServerHealthChecks({ servers, intervalMs: 30000, timeoutMs: 3000, page, browser,
    onHealthy: (...args) => changes.push(['healthy', ...args]),
    onUnhealthy: (...args) => changes.push(['unhealthy', ...args]),
    fetcher: (url, init) => { calls.push([url, init]); return fetcher(url, init) }, ...options,
  })
  return { page, browser, calls, changes, stop }
}

test('health checks bypass selection, use no credentials and recover HTTP only', async t => {
  let primaryHealthy = false
  const f = fixture(async url => (url.startsWith(A) && !primaryHealthy) ? new Response('<html/>') : ok())
  t.after(f.stop)
  await flush()
  assert.deepEqual(f.calls.map(([url]) => url), [`${A}/health`, `${B}/health`])
  for (const [, init] of f.calls) {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.headers, undefined)
  }
  assert.deepEqual(f.changes, [['unhealthy', A, 'http'], ['healthy', B, 'http']])
  primaryHealthy = true
  f.browser.dispatchEvent(new Event('online'))
  await flush()
  assert.deepEqual(f.changes.slice(-2), [['healthy', A, 'http'], ['healthy', B, 'http']])
})

test('a recovered primary is selected again without waiting for cooldown', async t => {
  const pool = createServerPool({ strategy: 'round-robin', servers: servers.map((server, priority) => ({ ...server, priority })) })
  pool.fail(A, 'http')
  pool.fail(A, 'websocket')
  assert.equal(pool.select('http').address, B)
  const f = fixture(async () => ok(), { onHealthy: pool.recover })
  t.after(f.stop)
  await flush()
  assert.equal(pool.select('http').address, A)
  assert.notEqual(pool.select('websocket').address, A)
})

test('offline or hidden cancels a round without damaging pool health; visible resumes', async t => {
  const f = fixture((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  t.after(f.stop)
  f.page.visibilityState = 'hidden'
  f.page.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(f.calls.length, 2)
  assert.ok(f.calls.every(([, init]) => init.signal.aborted))
  assert.deepEqual(f.changes, [])
  f.browser.navigator.onLine = false
  f.page.visibilityState = 'visible'
  f.page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(f.calls.length, 2)
  f.browser.navigator.onLine = true
  f.browser.dispatchEvent(new Event('online'))
  assert.equal(f.calls.length, 4)
  f.stop()
  await flush()
  assert.deepEqual(f.changes, [])
  f.browser.dispatchEvent(new Event('online'))
  assert.equal(f.calls.length, 4)
})

test('health timeout marks only the failing HTTP node and 429 does not change pool health', async t => {
  const f = fixture((url, { signal }) => url.startsWith(B) ? new Response(null, { status: 429 }) :
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })), { timeoutMs: 15 })
  t.after(f.stop)
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.deepEqual(f.changes, [['unhealthy', A, 'http']])
})
