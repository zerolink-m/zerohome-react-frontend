import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServerPool, parseServers, resolveServers } from '../src/utils/serverPool.js'

const A = 'https://a.example.test/v1'
const B = 'https://b.example.test/v1'
const C = 'https://c.example.test/v1'
const servers = [
  { address: A, supported: ['http', 'websocket'], weight: 3 },
  { address: B, supported: ['http', 'websocket'] },
  { address: C, supported: ['http'], priority: 10, weight: 100 },
]
const config = (strategy, settings = {}) => parseServers(JSON.stringify({ strategy, servers, ...settings }))

test('server settings preserve legacy HTTP defaults and disable background probes by default', () => {
  const { keepalive, failover, healthcheck, websocket } = config('round-robin')
  assert.equal(keepalive, false)
  assert.deepEqual(failover, { enabled: true, requestTimeoutMs: 9000, totalTimeoutMs: null, maxAttempts: null, cooldownMs: 60000 })
  assert.deepEqual(healthcheck, { intervalMs: 30000, timeoutMs: 3000 })
  assert.deepEqual(websocket, { connectTimeoutMs: 15000, reconnectDelayMs: 500, maxReconnectDelayMs: 10000 })
})

test('custom server settings survive origin resolution and drive the cooldown', () => {
  const parsed = config('round-robin', {
    keepalive: true, healthcheck: { intervalMs: 5000, timeoutMs: 250 },
    failover: { cooldownMs: 75, requestTimeoutMs: 200, totalTimeoutMs: 360, maxAttempts: 2 },
    websocket: { connectTimeoutMs: 500, reconnectDelayMs: 750, maxReconnectDelayMs: 3000 },
  })
  const settings = resolveServers(parsed, 'https://app.example.test')
  assert.equal(settings.keepalive, true)
  assert.equal(settings.healthcheck.timeoutMs, 250)
  assert.equal(settings.failover.maxAttempts, 2)
  assert.equal(settings.websocket.connectTimeoutMs, 500)
  let now = 0
  const pool = createServerPool(settings, { now: () => now })
  pool.fail(A, 'http')
  now = 74
  assert.equal(pool.select('http', { advance: false }).address, B)
  now = 75
  assert.equal(pool.select('http', { advance: false }).address, A)
})

test('invalid settings fail validation without echoing their values', () => {
  for (const [settings, key] of [
    [{ keepalive: 'true' }, /keepalive/], [{ healthcheck: [] }, /healthcheck/],
    [{ healthcheck: { intervalMs: 10 } }, /intervalMs/], [{ failover: { enabled: 1 } }, /enabled/],
    [{ failover: { maxAttempts: 0 } }, /maxAttempts/], [{ failover: { totalTimeoutMs: null } }, /totalTimeoutMs/],
    [{ websocket: { reconnectDelayMs: 100, maxReconnectDelayMs: 10 } }, /maxReconnectDelayMs/],
  ]) assert.throws(() => config('round-robin', settings), key)
})

test('weighted round-robin shares each protocol pool independently, ignoring backup weight', () => {
  const pool = createServerPool(config('weighted-round-robin'))
  const picks = protocol => Array.from({ length: 8 }, () => pool.select(protocol).address)
  const http = picks('http')
  assert.equal(http.filter(host => host === A).length, 6)
  assert.equal(http.filter(host => host === B).length, 2)
  assert.deepEqual(picks('websocket'), http)
})

test('unweighted round-robin ignores weights, and read-only selection does not consume turns', () => {
  const pool = createServerPool(config('round-robin'))
  assert.equal(pool.select('http').address, A)
  assert.equal(pool.select('http', { advance: false }).address, A)
  assert.equal(pool.select('http').address, B)
  assert.equal(pool.select('http').address, A)
})

test('transport cooldown and per-attempt exclusions are independent', () => {
  let now = 0
  const pool = createServerPool(config('round-robin'), { now: () => now, cooldown: 20 })
  pool.fail(A, 'http')
  assert.equal(pool.select('http').address, B)
  assert.equal(pool.select('websocket').address, A)
  assert.equal(pool.select('websocket', { exclude: new Set([A]) }).address, B)
  pool.fail(B, 'http')
  assert.equal(pool.select('http').address, C)
  assert.equal(pool.select('websocket', { exclude: new Set([A, B]) }), null)
  now = 20
  assert.notEqual(pool.select('http').address, C)
})

test('root-relative paths follow the page origin and do not duplicate resolved servers', () => {
  const relative = address => parseServers(JSON.stringify({ strategy: 'round-robin', servers: [
    { address, supported: ['http', 'websocket'] },
    { address: A, supported: ['http'], priority: 10 },
  ] }))
  const settings = relative('/v1/')
  assert.equal(settings.servers[0].address, '/v1')
  assert.equal(resolveServers(settings, 'https://front.example.test:8443').servers[0].address, 'https://front.example.test:8443/v1')
  assert.equal(resolveServers(relative('/'), 'http://localhost:5173').servers[0].address, 'http://localhost:5173')
  assert.throws(() => resolveServers(settings, 'https://a.example.test'), /same endpoint/)
  for (const address of ['v1', './v1', '//other.example.test/v1', '/\\other.example.test/v1', '/..//other.example.test/v1', '/v1?token=x', '/v1#foo']) {
    assert.throws(() => relative(address), /root-relative path/)
  }
})

test('omitted supported defaults to HTTP and WebSocket regardless of the path', () => {
  const parsed = parseServers(JSON.stringify({ strategy: 'round-robin', servers: [
    { address: 'https://a.example.test/not-v1' },
    { address: B, supported: ['http'] },
  ] }))
  assert.deepEqual(parsed.servers[0].supported, ['http', 'websocket'])
  assert.deepEqual(parsed.servers[1].supported, ['http'])
  const pool = createServerPool(parsed)
  assert.equal(pool.select('websocket').address, 'https://a.example.test/not-v1')
  pool.fail('https://a.example.test/not-v1', 'websocket')
  assert.equal(pool.select('websocket'), null)
  assert.throws(() => parseServers(JSON.stringify({ strategy: 'round-robin', servers: [{ address: A, supported: null }] })), /supported/)
})

test('invalid server configuration fails without exposing its contents', () => {
  for (const raw of [undefined, '{', '{}', JSON.stringify({ strategy: 'weighted-round-robin', servers: [
    { address: 'https://private:secret@example.test/v1', supported: ['http'] },
  ] })]) assert.throws(() => parseServers(raw), error => error.message.startsWith('SERVERS:') && !error.message.includes('secret'))
  assert.throws(() => parseServers(JSON.stringify({ strategy: 'round-robin', servers: [{ address: A, supported: ['websocket'] }] })), /at least one server must support http/)
  assert.throws(() => parseServers(JSON.stringify({ strategy: 'round-robin', servers: [{ address: A, supported: ['http'], weight: 0 }] })), /weight/)
})
