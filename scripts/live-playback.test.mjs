import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diagnoseNativeHls, mediaTransportFailure, readMediaError } from '../src/utils/hlsDiagnostics.js'
import { watchLivePlayback } from '../src/utils/livePlayback.js'
import { takeSegment, parseMoof, findBox } from '../src/utils/fmp4.js'

const url = 'https://example.invalid/playlist.m3u8?token=private'

test('native error checks only the original playlist, never logs tokens or follows segment links', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('#EXTM3U\nhttps://other.invalid/private.ts', {
    headers: { 'content-type': 'Text/HTML; charset=private' },
  }))
  const result = await diagnoseNativeHls(url, new AbortController().signal, true)
  assert.equal(fetch.mock.callCount(), 1)
  const [request, options] = fetch.mock.calls[0].arguments
  assert.equal(request, url)
  assert.equal(options.credentials, 'omit')
  assert.equal(options.redirect, 'error')
  assert.equal(options.cache, 'no-store')
  assert.equal(result.status, 200)
  assert.equal(result.bodyKind, 'playlist')
  assert.equal(result.contentType, 'text/html')
  assert(!JSON.stringify(result).includes('private'))
  assert(!mediaTransportFailure(result))
})

test('gateway HTML and unreadable probes differ from API JSON and share denial', async t => {
  const responses = [
    new Response('<html>private</html>', { status: 502 }),
    new Response('{"code":"403","error":"private"}', { status: 502 }),
    new Response('private', { status: 403 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => {
    if (responses.length) return responses.shift()
    throw new TypeError('private')
  })
  const probe = () => diagnoseNativeHls(url, new AbortController().signal, false)
  const gateway = await probe()
  assert.equal(gateway.bodyKind, 'html')
  assert(mediaTransportFailure(gateway))
  const api = await probe()
  assert.equal(api.code, '403')
  assert(!mediaTransportFailure(api))
  const denied = await probe()
  assert.equal(denied.status, 403)
  assert(!mediaTransportFailure(denied))
  const blocked = await probe()
  assert.deepEqual(blocked, { reason: 'unreadable' })
  assert(mediaTransportFailure(blocked))
})

test('probe aborts on unmount or deadline, error envelope read is byte bounded', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  }))
  const controller = new AbortController()
  const stale = diagnoseNativeHls(url, controller.signal, true)
  controller.abort()
  assert.equal(await stale, null)
  const hung = diagnoseNativeHls(url, new AbortController().signal, true)
  t.mock.timers.tick(3000)
  assert.deepEqual(await hung, { reason: 'timeout' })
  let cancelled = false
  const stream = new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(65536)) },
    cancel() { cancelled = true },
  })
  const sample = await readMediaError(new Response(stream))
  assert.equal(sample.bytes, 8192)
  assert(cancelled)
})

test('watchdog catches frozen images despite audio/buffer growth; ignores pause and hidden tabs; cancels on cleanup', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let now = 0
  const tick = ms => { now += ms; t.mock.timers.tick(ms) }
  t.mock.method(performance, 'now', () => now)
  globalThis.document = new EventTarget()
  t.after(() => { delete globalThis.document })
  let frames = 0
  let started = 0
  let stalled = 0
  const video = {
    controls: true, paused: false, currentTime: 0,
    buffered: { length: 1, end: () => now / 1000 },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: frames, droppedVideoFrames: 0 }),
    requestVideoFrameCallback: () => 1,
    cancelVideoFrameCallback: t.mock.fn(),
  }
  const stop = watchLivePlayback(video, {
    onProgress: () => started++, onStall: () => stalled++,
  })
  tick(1000)
  assert.equal(started, 0)
  frames++
  tick(1000)
  assert.equal(started, 1)
  video.paused = true
  tick(30000)
  video.paused = false
  document.hidden = true
  tick(30000)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  video.currentTime += 15
  tick(14000)
  assert.equal(stalled, 0)
  tick(1000)
  assert.equal(stalled, 1)
  stop()
  tick(30000)
  assert.equal(stalled, 1)
  assert.equal(video.cancelVideoFrameCallback.mock.callCount(), 1)
})

test('partial fMP4 moof/mdat pairs remain pending until the final byte arrives', () => {
  const pair = Uint8Array.from([0, 0, 0, 8, ...Buffer.from('moof'), 0, 0, 0, 10, ...Buffer.from('mdat'), 1, 2])
  for (let n = 0; n < pair.length; n++) assert.equal(takeSegment(pair.subarray(0, n)), null)
  assert.deepEqual(takeSegment(pair).segment, pair)
})

test('WebCodecs rejects incomplete fMP4 sample tables before reading adjacent data', () => {
  const box = (name, ...data) => [0, 0, 0, 8 + data.length, ...Buffer.from(name), ...data]
  const tfhd = box('tfhd', 0, 0, 0, 0, 0, 0, 0, 1)
  const trun = box('trun', 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 10)
  const buf = Uint8Array.from(box('moof', ...box('traf', ...tfhd, ...trun)))
  assert.throws(() => parseMoof(buf, findBox(buf, 0, buf.length, 'moof')), RangeError)
})
