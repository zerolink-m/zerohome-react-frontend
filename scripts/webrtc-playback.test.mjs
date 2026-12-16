import test from 'node:test'
import assert from 'node:assert/strict'
import { createServerPool } from '../src/utils/serverPool.js'
import { createVideoWatchdog, inboundVideo, selectWebrtcServer, sourceCloseReason, sourceRetryFactor, websocketFailure } from '../src/utils/webrtcPlayback.js'
import { scheduleStreamRetry } from '../src/utils/streamRetry.js'

test('forced reconnect reuses a working node, but respects exclusion, cooldown, priority and failover off', () => {
  const servers = ['a', 'b', 'backup'].map((address, i) => ({ address, priority: i === 2 ? 2 : 1, supported: ['websocket'] }))
  const pool = createServerPool({ servers, strategy: 'round-robin' })
  const select = (reconnectServer, excludeServers, failover = true) => selectWebrtcServer({
    servers, selectServer: pool.select, failover, reconnectServer, excludeServers,
  })?.address
  assert.equal(select(), 'a')
  assert.equal(select('a'), 'a')
  assert.equal(select(), 'b') // independent players retain round robin
  assert.equal(select('a', new Set(['a'])), 'b')
  pool.fail('b', 'websocket')
  assert.equal(select('b'), 'a')
  assert.equal(select('backup'), 'a')
  pool.fail('a', 'websocket')
  assert.equal(select('a'), 'backup')
  assert.equal(select('a', undefined, false), 'a')
  pool.fail('backup', 'websocket')
  assert.equal(select('a'), undefined)
})

test('only inbound video contributes to progress; increasing bytes, frames received and clock cannot hide a decoder freeze', () => {
  const watchdog = createVideoWatchdog(0)
  watchdog.frame(0)
  const report = n => inboundVideo([
    { type: 'inbound-rtp', kind: 'audio', bytesReceived: n * 10 },
    { type: 'outbound-rtp', kind: 'video', framesDecoded: n },
    { type: 'inbound-rtp', mediaType: 'video', bytesReceived: n, framesReceived: n, framesDecoded: 1 },
  ])
  assert.deepEqual(report(4), { bytesReceived: 4, framesReceived: 4, framesDecoded: 1 })
  watchdog.sample(1000, report(1), false)
  assert.equal(watchdog.sample(8000, report(8), false).stale, false)
  assert.equal(watchdog.sample(9000, { ...report(9), currentTime: 9 }, false).stale, true)
})

test('first frame deadline is independent of ICE and network progress; visibility resume grants fresh grace', () => {
  const watchdog = createVideoWatchdog(0)
  assert.equal(watchdog.sample(12000, { framesDecoded: 40 }, true).stale, true)
  watchdog.frame(13000)
  watchdog.resume(100000)
  assert.equal(watchdog.sample(101000, {}, true).stale, false)
  watchdog.frame(107000)
  assert.equal(watchdog.sample(108000, {}, true).stale, false)
  assert.equal(watchdog.sample(115000, {}, true).stale, true)
})

test('fallback counters support playback without frame callbacks', () => {
  const watchdog = createVideoWatchdog(0)
  watchdog.frame(0)
  for (const key of ['bytesReceived', 'framesReceived', 'presented', 'framesDecoded']) {
    assert.equal(watchdog.sample(10000, { [key]: 1 }, false).stale, false)
  }
  assert.equal(watchdog.sample(19000, { presented: 1, bytesReceived: 200 }, false).stale, true)
})

test('shared media retry waits offline, wakes once online and honours cancellation', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const window = new EventTarget()
  const navigator = { onLine: false }
  for (const [key, value] of Object.entries({ window, navigator })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
  }
  let attempts = 0
  scheduleStreamRetry(1000, () => attempts++)
  t.mock.timers.tick(1000)
  assert.equal(attempts, 0)
  navigator.onLine = true
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('online'))
  assert.equal(attempts, 1)
  const cancel = scheduleStreamRetry(1000, () => attempts++)
  cancel()
  window.dispatchEvent(new Event('online'))
  t.mock.timers.tick(1000)
  assert.equal(attempts, 1)
  scheduleStreamRetry(1000, () => attempts++)
  t.mock.timers.tick(1000)
  assert.equal(attempts, 2)
})

test('a dropped established socket does not quarantine primary before offline; true upgrade failures still fail over', () => {
  const servers = [0, 1, 10].map(priority => ({ address: `node${priority}`, priority, supported: ['websocket'] }))
  const pool = createServerPool({ servers })
  const reconnect = () => selectWebrtcServer({ servers, selectServer: pool.select, failover: true, reconnectServer: 'node0' }).address
  const closed = { code: 1006, wasClean: false }
  assert.equal(websocketFailure(closed, { playing: true, mediaConnected: false }), null)
  assert.equal(websocketFailure(closed, { playing: false, mediaConnected: true }), null)
  assert.equal(reconnect(), 'node0')
  assert.equal(websocketFailure(closed, { receivedSignalingError: true }).transportFailure, false)
  assert.equal(websocketFailure(closed, {}).transportFailure, true)
  pool.fail('node0', 'websocket')
  assert.equal(reconnect(), 'node1')
  pool.fail('node1', 'websocket')
  assert.equal(reconnect(), 'node10')
  pool.recover('node0', 'websocket')
  assert.equal(reconnect(), 'node0')
})

test('1012 followed by 1011 shares a single quick retry before auto fallback; forced stays on WebRTC', () => {
  assert.equal(sourceCloseReason(1012), 'source_restart')
  assert.equal(sourceCloseReason(1011), 'source_unavailable')
  assert.equal(sourceRetryFactor(1012, 1, false), 1)
  assert.equal(sourceRetryFactor(1011, 2, false), null)
  assert.equal(sourceRetryFactor(1011, 1, false), 4)
  assert.equal(sourceRetryFactor(1012, 2, false), null)
  assert.equal(sourceRetryFactor(1011, 2, true), 4)
  assert.equal(sourceRetryFactor(1012, 3, true), 1)
  assert.equal(sourceRetryFactor(1008, 1, true), null)
})
