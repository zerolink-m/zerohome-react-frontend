import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'

for (const format of ['webrtc', 'hls', 'fmp4']) {
  test(`stream diagnostics: only ${format} enabled; ignore raw payloads and URLs`, async t => {
    const formats = ['webrtc', 'hls', 'fmp4']
    const vite = await createServer({ configFile: false, envDir: false,
      server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true, include: [] },
      define: Object.fromEntries(formats.map(f => [
        `import.meta.env.VITE_APP_${f.toUpperCase()}_ERROR_DEBUG`, JSON.stringify(String(f === format)),
      ])),
    })
    t.after(() => vite.close())
    const { streamErrorDebug, streamErrorDebugEnabled } = await vite.ssrLoadModule('/src/utils/streamErrorDebug.js')
    const messages = []
    t.mock.method(console, 'warn', (...args) => messages.push(args))
    for (const f of formats) {
      assert.equal(streamErrorDebugEnabled(f), f === format)
      streamErrorDebug(f, 'failure', {
        reason: 'source_restart', status: 502, nodeIndex: 0, wsCloseCode: 1012, online: false,
        mediaCode: 4, bodyKind: 'json', contentType: 'application/json', code: '332',
        token: 'private', url: 'https://test.invalid/?token=private', headers: { Authorization: 'private' },
        details: 'Bearer private', errorName: new Error('private'), message: 'private', sdp: 'private',
      })
    }
    assert.equal(messages.length, 1)
    const [[label, info]] = messages
    assert.equal(label, `[stream:${format}] failure`)
    assert.equal(info.reason, 'source_restart')
    assert.equal(info.nodeIndex, 0)
    assert.equal(info.code, '332')
    assert.equal(info.online, false)
    assert.equal(info.contentType, 'application/json')
    assert.doesNotMatch(JSON.stringify(messages), /private|test.invalid/)
  })
}
