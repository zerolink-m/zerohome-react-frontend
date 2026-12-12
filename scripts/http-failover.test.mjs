import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { parseServers } from '../src/utils/serverPool.js'

const addresses = ['primary', 'backup', 'reserve'].map(name => `https://${name}.example.test/v1`)
const success = () => Response.json({ code: '000', data: { ok: true } })
const proxyError = () => new Response('upstream unavailable', { status: 503 })

async function mockClient(t, failover) {
  const config = parseServers(JSON.stringify({ strategy: 'round-robin', failover,
    servers: addresses.map((address, priority) => ({ address, priority })),
  }))
  const vite = await createServer({
    configFile: false, envDir: false, server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { __SERVERS__: JSON.stringify(config) },
  })
  t.after(() => vite.close())
  const client = await vite.ssrLoadModule('/src/api/client.js')
  const pool = await vite.ssrLoadModule('/src/api/endpoints.js')
  const calls = []
  const respond = reply => {
    calls.length = 0
    t.mock.method(globalThis, 'fetch', (url, init) => {
      const address = addresses.find(address => url.startsWith(`${address}/`))
      assert.ok(address, `unexpected mocked URL ${url}`)
      calls.push(address)
      return reply(address, init)
    })
  }
  return { ...client, pool, calls, respond }
}

function mockTime(t) {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return ms => {
    time += ms
    t.mock.timers.tick(ms)
  }
}

function stalledBody() {
  let started
  const reading = new Promise(resolve => { started = resolve })
  const read = () => {
    started()
    return new Promise(() => {})
  }
  return { read, reading }
}

test('disabled HTTP failover makes one attempt and does not quarantine the host', async t => {
  const { request, pool, calls, respond } = await mockClient(t, { enabled: false, requestTimeoutMs: 100 })
  const advance = mockTime(t)
  const stalled = stalledBody()
  let attemptSignal
  respond((_, { signal }) => {
    attemptSignal = signal
    return { json: stalled.read }
  })
  const pending = assert.rejects(request('/health', { auth: false }), { httpStatus: 0 })
  await stalled.reading
  advance(100)
  await pending
  assert.equal(attemptSignal.aborted, true)
  assert.deepEqual(calls, [addresses[0]])
  assert.equal(pool.getHostState().onBackup, false)
  respond(() => success())
  assert.deepEqual(await request('/health', { auth: false }), { ok: true })
  assert.deepEqual(calls, [addresses[0]])
})

test('HTTP maxAttempts counts the initial try; writes and pinned reads use one host', async t => {
  const { request, pool, calls, respond } = await mockClient(t, { maxAttempts: 2, cooldownMs: 0 })
  respond(() => proxyError())
  await assert.rejects(request('/health', { auth: false, method: 'OPTIONS' }), { httpStatus: 503 })
  assert.deepEqual(calls, addresses.slice(0, 2))
  assert.equal(pool.getHostState().onBackup, false)
  for (const [options, expected] of [
    [{ method: 'POST' }, addresses[0]],
    [{ method: 'POST', base: addresses[1] }, addresses[1]],
    [{ base: addresses[2] }, addresses[2]],
  ]) {
    respond(() => proxyError())
    await assert.rejects(request('/health', { auth: false, ...options }), { httpStatus: 503 })
    assert.deepEqual(calls, [expected])
  }
})

test('real API errors and caller cancellation do not retry or quarantine', async t => {
  const { request, fetchAuthorizedBlob, pool, calls, respond } = await mockClient(t)
  respond(() => Response.json({ code: '363', data: { id: 7 }, error: { error: 'API failure' } }, { status: 502 }))
  await assert.rejects(request('/health', { auth: false }), { httpStatus: 502, code: '363', message: 'API failure', data: { id: 7 } })
  assert.deepEqual(calls, [addresses[0]])
  assert.equal(pool.getHostState().onBackup, false)

  const stalled = stalledBody()
  let attemptSignal
  respond((_, { signal }) => {
    attemptSignal = signal
    return { ok: true, status: 200, headers: new Headers({ 'Content-Type': 'image/jpeg' }), blob: stalled.read }
  })
  const controller = new AbortController()
  const reason = new Error('test cancellation')
  const pending = assert.rejects(fetchAuthorizedBlob('/snapshot', { signal: controller.signal, expectImage: true }), error => error === reason)
  await stalled.reading
  controller.abort(reason)
  await pending
  assert.equal(attemptSignal.aborted, true)
  assert.deepEqual(calls, [addresses[0]])
  assert.equal(pool.getHostState().onBackup, false)
  await assert.rejects(request('/health', { auth: false, signal: controller.signal }), error => error === reason)
  assert.deepEqual(calls, [addresses[0]])
})

test('HTTP total timeout covers multiple attempts including stalled JSON bodies', async t => {
  const { request, pool, calls, respond } = await mockClient(t, { requestTimeoutMs: 100, totalTimeoutMs: 150 })
  const advance = mockTime(t)
  const first = stalledBody()
  const second = stalledBody()
  const signals = []
  respond((address, { signal }) => {
    signals.push(signal)
    if (address === addresses[0]) return { json: first.read }
    if (address === addresses[1]) return { json: second.read }
    return success()
  })
  const pending = assert.rejects(request('/health', { auth: false }), { httpStatus: 0 })
  await first.reading
  advance(100)
  await second.reading
  assert.equal(signals[0].aborted, true)
  advance(49)
  assert.equal(signals[1].aborted, false)
  advance(1)
  await pending
  assert.equal(signals[1].aborted, true)
  assert.deepEqual(calls, addresses.slice(0, 2))
  // The primary exhausted its full per-attempt limit; backup only exhausted the shared budget.
  assert.equal(pool.getBaseUrl(), addresses[1])
  respond(() => success())
  assert.deepEqual(await request('/health', { auth: false }), { ok: true })
  assert.deepEqual(calls, [addresses[1]])
})

test('HTTP attempt timeout also retries stalled image bodies', async t => {
  const { fetchAuthorizedBlob, calls, respond } = await mockClient(t, { requestTimeoutMs: 50 })
  const advance = mockTime(t)
  const stalled = stalledBody()
  const imageHeaders = new Headers({ 'Content-Type': 'image/jpeg' })
  respond(address => address === addresses[0]
    ? { ok: true, status: 200, headers: imageHeaders, blob: stalled.read }
    : new Response('test image', { headers: imageHeaders }))
  const pending = fetchAuthorizedBlob('/snapshot', { expectImage: true })
  await stalled.reading
  advance(50)
  assert.equal(await (await pending).text(), 'test image')
  assert.deepEqual(calls, addresses.slice(0, 2))
})
