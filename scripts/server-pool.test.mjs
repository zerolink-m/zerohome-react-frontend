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
const config = strategy => parseServers(JSON.stringify({ strategy, servers }))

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
