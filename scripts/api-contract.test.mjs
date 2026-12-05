import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createServer } from 'vite'

const session = 'test-session-token-only'
const publicToken = 'test-share-token-only'
const tokenQuery = token => token.match(/.{1,10}/g).join('-')

const list = key => ({ [key]: [{ id: 7 }], settings: { total: 31, limit: 25, offset: 0 } })
const named = key => ({ [key]: { id: 7 } })

// The last item is the mocked CursedJSON data, not an extra request argument.
const cases = [
  ['config', 'getFrontendConfig', [], 'GET', '/config/frontend', { config: { version: 'v4.14.2-Release' } }, false],
  ['config', 'getServerTime', [], 'GET', '/config/time', { time: 1760000000 }, false],
  ['config', 'getConfig', [], 'GET', '/config', { config: { actual_version: 'v4.15.0-Release' } }, false],
  ['config', 'getHealth', [], 'GET', '/health', { status: 'ok' }, false],
  ['config', 'getVersion', [], 'GET', '/version', { version: { app: '5.2.1' } }, false],
  ['streaming', 'getSupportedStreams', [], 'GET', '/config/frontend/supported_streams', { streams: [] }, false],
  ['streaming', 'getIceConfig', [publicToken], 'GET', '/webrtc/ice', { ice: { ice_servers: [], ttl: 900 } }, publicToken],
  ['auth', 'register', [{ name: 'A', surname: 'B', email: 'test@example.test', password: 'test-value' }], 'POST', '/auth/register', { user: { id: 7 }, token: session }, false, 'user'],
  ['auth', 'login', [{ email: 'test@example.test', password: 'test-value' }], 'POST', '/auth/login', { token: session }, false, 'credentials'],
  ['auth', 'logout', [], 'POST', '/auth/logout', named('session')],
  ['users', 'getMe', [], 'GET', '/users/me', named('user')],
  ['sessions', 'listSessions', [7], 'GET', '/users/7/sessions', list('sessions')],
  ['sessions', 'getSession', [7, 8], 'GET', '/users/7/sessions/8', named('session')],
  ['sessions', 'deleteSession', [7, 8], 'DELETE', '/users/7/sessions/8', named('session')],
  ['sessions', 'getSessionsBulk', [7, [8, 9]], 'GET', '/users/7/sessions/bulk/8,9', { sessions: [] }],
  ['sessions', 'deleteSessionsBulk', [7, [8, 9]], 'DELETE', '/users/7/sessions/bulk/8,9', { sessions: [] }],
  ['nodes', 'listNodes', [], 'GET', '/nodes', list('nodes')],
  ['nodes', 'getNode', ['node-1'], 'GET', '/nodes/node-1', named('node')],
  ['nodes', 'patchNode', ['node-1', { settings: {} }], 'PATCH', '/nodes/node-1', named('node'), true, 'node'],
  ['systemSettings', 'listSystemSettings', [], 'GET', '/system-settings', list('system_settings')],
  ['systemSettings', 'getSystemSetting', ['key'], 'GET', '/system-settings/key', named('system_setting')],
  ['systemSettings', 'patchSystemSetting', ['key', 1], 'PATCH', '/system-settings/key', named('system_setting'), true, 'setting'],
  ['cluster', 'getCluster', [], 'GET', '/cluster', named('cluster')],
  ['cluster', 'listAssignments', [], 'GET', '/assignments', list('assignments')],
  ['cluster', 'getAssignment', ['hls', 7], 'GET', '/assignments/hls/7', named('assignment')],
  ['cams', 'getPtz', [7], 'GET', '/cams/7/ptz', named('ptz')],
  ['cams', 'setPtz', [7, { pan: 0 }], 'POST', '/cams/7/ptz', named('ptz'), true, 'ptz'],
  ['cams', 'patchOnvifSettings', [7, { onvif_enabled: 1 }], 'PATCH', '/cams/7/onvif', named('onvif'), true, 'onvif'],
  ['cams', 'getRecordingSettings', [7], 'GET', '/cams/7/recording', named('recording_config')],
  ['cams', 'patchRecordingSettings', [7, { record: 0 }], 'PATCH', '/cams/7/recording', named('recording_config'), true, 'recording_config'],
  ['cams', 'listRecordings', [7], 'GET', '/cams/7/recordings', list('recordings')],
  ['cams', 'getRecording', [7, 'clip'], 'GET', '/cams/7/recordings/clip', named('recording')],
  ['cams', 'getPushSettings', [7], 'GET', '/cams/7/push-settings', named('push_settings')],
  ['cams', 'patchPushSettings', [7, { enabled: true }], 'PATCH', '/cams/7/push-settings', named('push_settings'), true, 'push_settings'],
  ['cams', 'getMotionStatus', [7], 'GET', '/cams/7/motion/status', named('motion')],
  ['cams', 'startMotionDetection', [7], 'POST', '/cams/7/motion/start', named('motion')],
  ['cams', 'stopMotionDetection', [7], 'POST', '/cams/7/motion/stop', named('motion')],
  ['motion', 'listMotionEvents', [7], 'GET', '/cams/7/motion/events', list('motion_events')],
  ['motion', 'getMotionEvent', [7], 'GET', '/motion/events/7', named('motion_event')],
  ['motion', 'deleteMotionEvent', [7], 'DELETE', '/motion/events/7', named('motion_event')],
  ['switches', 'openSwitch', [7], 'POST', '/switches/7/open', { open: { success: true } }],
  ['switches', 'getSwitchState', [7], 'GET', '/switches/7/state', { state: { state: 0 } }],
  ['switches', 'setSwitchState', [7, 1], 'POST', '/switches/7/state', { state: { state: 1 } }, true, 'state'],
  ['switches', 'getSwitchPushSettings', [7], 'GET', '/switches/7/push-settings', named('push_settings')],
  ['switches', 'patchSwitchPushSettings', [7, { enabled: true }], 'PATCH', '/switches/7/push-settings', named('push_settings'), true, 'push_settings'],
  ['connections', 'syncConnection', [7], 'POST', '/connections/7/sync', named('connection')],
  ['invitations', 'acceptInvitation', [7], 'POST', '/invitations/7/accept', named('invitation')],
  ['invitations', 'declineInvitation', [7], 'POST', '/invitations/7/decline', named('invitation')],
  ['stats', 'getAllStats', [24], 'GET', '/stats', { system: {} }],
  ...Object.entries({ System: 'system', Stream: 'streams', Camera: 'cameras', Recording: 'recordings', Motion: 'motion', User: 'users', Error: 'errors', Performance: 'performance' })
    .map(([name, route]) => ['stats', `get${name}Stats`, [], 'GET', `/stats/${route}`, { [route]: {} }]),
]

for (const [path, key, name, plural, body] of [
  ['users', 'user', 'User', 'Users', { name: 'A', surname: 'B', email: 'test@example.test', password: 'test-value' }],
  ['cams', 'cam', 'Cam', 'Cams', { protocol: 'rtsp', address: 'example.test', port: 554, username: 'test', password: 'test-value' }],
  ['switches', 'switch', 'Switch', 'Switches', { control_protocol: 'custom', control_metadata: {} }],
  ['connections', 'connection', 'Connection', 'Connections', { provider: 'ufanet-smart-home', name: 'Test', meta: { contract: 'test', password: 'test-value' } }],
  ['invitations', 'invitation', 'Invitation', 'Invitations', { device_type: 'cams', device_id: 7, email: 'test@example.test' }],
  ['shares', 'share', 'Share', 'Shares', { device_type: 'cams', device_id: 7, type: 'stream' }],
]) {
  cases.push(
    [path, `list${plural}`, [], 'GET', `/${path}`, list(path)],
    [path, `get${name}`, [7], 'GET', `/${path}/7`, named(key)],
    [path, `create${name}`, [body], 'POST', `/${path}`, named(key), true, key],
    [path, `delete${name}`, [7], 'DELETE', `/${path}/7`, named(key)],
    [path, `get${plural}Bulk`, [[7, 8]], 'GET', `/${path}/bulk/7,8`, { [path]: [] }],
    [path, `create${plural}Bulk`, [[body]], 'POST', `/${path}/bulk`, { [path]: [] }, true, path],
    [path, `delete${plural}Bulk`, [[7, 8]], 'DELETE', `/${path}/bulk/7,8`, { [path]: [] }],
  )
  if (path !== 'shares' && path !== 'invitations') {
    cases.push(
      [path, `patch${name}`, [7, { name: 'New name' }], 'PATCH', `/${path}/7`, named(key), true, key],
      [path, `patch${plural}Bulk`, [[7, 8], [{ name: 'A' }, { name: 'B' }]], 'PATCH', `/${path}/bulk/7,8`, { [path]: [] }, true, path],
    )
  }
}

const media = [
  ['cams', 'streamUrl', [7, session], '/cams/7/stream'],
  ['cams', 'snapshotUrl', [7], '/cams/7/snapshot'],
  ['cams', 'recordingFileUrl', [7, 'clip name.mp4'], '/cams/7/recordings/clip%20name.mp4/file'],
  ['cams', 'recordingSnapshotUrl', [7, 'clip', 2.5], '/cams/7/recordings/clip/snapshot', { at: '2.5' }],
  ['streaming', 'hlsPlaylistUrl', [7], '/cams/7/hls/playlist.m3u8'],
  ['streaming', 'hlsSegmentUrl', [7, 'seg.ts'], '/cams/7/hls/seg.ts'],
  ['streaming', 'hlsArchivePlaylistUrl', [7, { start: 1760000000, duration: 90 }], '/cams/7/hls/archive/playlist.m3u8', { start: '1760000000', duration: '90' }],
  ['streaming', 'hlsArchiveResourceUrl', [7, 'media key', { start: 1760000000, duration: 90 }], '/cams/7/hls/archive/resource/media%20key', { start: '1760000000', duration: '90' }],
]

const checked = []
test('ZeroCams API adapters use documented paths, auth and request envelopes', async t => {
  process.env.VITE_API_BASE_URL = 'https://main.example.test/v1'
  process.env.VITE_WS_BASE_URL = 'wss://stream.example.test/v1'
  const storage = new Map()
  globalThis.window = { navigator, matchMedia: () => ({ matches: false }), addEventListener() {} }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return storage.size },
    key: index => [...storage.keys()][index] ?? null,
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } })
  const server = await createServer({ envDir: false, server: { middlewareMode: true, ws: false } })
  const modules = new Map()
  const api = async name => {
    if (!modules.has(name)) modules.set(name, await server.ssrLoadModule(`/src/api/${name}.js`))
    return modules.get(name)
  }
  let calls = []
  let reply
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    assert.ok(url.hostname.endsWith('.example.test'), 'only mock hosts are allowed')
    const call = { url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body && JSON.parse(init.body) }
    calls.push(call)
    return reply(call)
  }
  const json = (data, code = '000', status = 200, error = {}, metadata = {}) => Response.json({ code, data, error, metadata }, { status })
  try {
    const authStore = await api('authStore')
    storage.set('zc_session_token', 'old.e30.signature')
    reply = () => json({ token: session }, '036')
    assert.equal(await (await api('auth')).exchangeAccess(), session)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url.pathname, '/v1/auth/new-refresh')
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].headers.get('Authorization'), 'Bearer old.e30.signature')
    assert.equal(calls[0].body, undefined)
    checked.push(['post', '/v1/auth/new-refresh'])

    for (const [module, fn, args, method, route, data, auth = true, bodyKey] of cases) {
      await t.test(`${method} ${route}`, async () => {
        calls = []
        reply = ({ url }) => url.pathname === '/v1/version' && fn === 'getConfig'
          ? json({ version: { app: '5.2.1' } })
          : json(data, fn === 'getConfig' ? '384' : '000')
        const response = await (await api(module))[fn](...args)
        assert.notEqual(response, undefined)
        assert.equal(calls.length, fn === 'getConfig' ? 2 : 1)
        const [call] = calls
        assert.equal(call.method, method)
        assert.equal(call.url.pathname, `/v1${route}`)
        assert.equal(call.headers.get('Authorization'), auth ? `Bearer ${auth === true ? session : auth}` : null)
        if (bodyKey) assert.deepEqual(Object.keys(call.body.data), [bodyKey])
        else assert.equal(call.body, undefined)
        checked.push([method.toLowerCase(), call.url.pathname])
      })
    }

    await t.test('connection invitations respect rollout and repeat accept is successful', async () => {
      const invitations = await api('invitations')
      const invitation = { device_type: 'connections', device_id: 7, email: 'guest@example.test' }
      calls = []
      reply = () => json(null, '007')
      assert.equal(await invitations.acceptInvitation(7), null)
      assert.equal(calls[0].url.pathname, '/v1/invitations/7/accept')
      for (const code of ['396', '397']) {
        reply = () => json(null, code, 400)
        await assert.rejects(invitations.acceptInvitation(7), { code, httpStatus: 400 })
      }
      assert.equal(invitations.connectionInvitationsEnabled, process.env.VITE_CONNECTION_INVITATIONS !== 'false')
      calls = []
      if (invitations.connectionInvitationsEnabled) {
        reply = call => json(call.url.pathname.endsWith('/bulk') ? { invitations: [invitation] } : { invitation }, '039')
        assert.deepEqual(await invitations.createInvitation(invitation), invitation)
        assert.deepEqual(await invitations.createInvitationsBulk([invitation]), [invitation])
        assert.deepEqual(calls.map(call => call.body.data), [{ invitation }, { invitations: [invitation] }])
      } else {
        await assert.rejects(invitations.createInvitation(invitation), { message: invitations.CONNECTION_INVITATIONS_DISABLED })
        await assert.rejects(invitations.createInvitationsBulk([invitation]), { message: invitations.CONNECTION_INVITATIONS_DISABLED })
        assert.equal(calls.length, 0)
      }
    })

    await t.test('shared connections distinguish the guest from the owner and admin', async () => {
      const { listConnections, canManageConnection } = await api('connections')
      const connection = { id: 7, uid: 3, enabled: 1, meta: {}, last_sync_error: null }
      reply = () => json({ connections: [connection], settings: { total: 1 } })
      const { items } = await listConnections()
      assert.deepEqual(items, [connection])
      assert.equal(canManageConnection(items[0], { uid: 8, role: 'user' }), false)
      assert.equal(canManageConnection(items[0], { uid: '3', role: 'user' }), true)
      assert.equal(canManageConnection(items[0], { uid: 8, role: 'admin' }), true)
    })

    await t.test('device access changes drop list snapshots only for the current user', async () => {
      const { clearDeviceListSnapshots, saveListSnapshot, loadListSnapshot, saveProfileSnapshot, loadProfileSnapshot } = await api('snapshots')
      const filter = { offset: 25, limit: 25 }
      const data = { items: [{ id: 7 }], total: 26 }
      const types = ['cams', 'switches', 'connections']
      for (const type of types) {
        saveListSnapshot(3, type, filter, data)
        saveListSnapshot(8, type, filter, data)
      }
      const profile = { id: 3, name: 'Owner' }
      saveProfileSnapshot(3, profile)
      clearDeviceListSnapshots(3)
      for (const type of types) {
        assert.equal(loadListSnapshot(3, type, filter), null)
        assert.deepEqual(loadListSnapshot(8, type, filter), data)
      }
      assert.deepEqual(loadProfileSnapshot(3), profile)
    })

    await t.test('node updates omit read-only capability support flags', async () => {
      calls = []
      const settings = { workers: 4 }
      const capabilities = {
        hls: { supported: true, enabled: false },
        ingest: { supported: true, capacity: null },
        motion: { supported: false, capacity: 0 },
      }
      reply = () => json({ node: { capabilities } }, '002')
      const result = await (await api('nodes')).patchNode('node-1', { settings, capabilities })
      assert.deepEqual(calls[0].body.data.node, {
        settings,
        capabilities: {
          hls: { enabled: false },
          ingest: { capacity: null },
          motion: { capacity: 0 },
        },
      })
      assert.equal(capabilities.hls.supported, true)
      assert.equal(result.node.capabilities.motion.supported, false)
      const { patchNode } = await api('nodes')
      await patchNode('node-1', { capabilities: { motion: { capacity: 3 } } })
      assert.deepEqual(calls[1].body.data.node.capabilities, { motion: { capacity: 3 } })
      await assert.rejects(async () => patchNode('node-1', { capabilities: { motion: { capacity: -1 } } }), TypeError)
      assert.equal(calls.length, 2)
    })

    await t.test('media URL paths and tokens', async () => {
      for (const [module, fn, args, route, params = {}] of media) {
        const url = new URL((await api(module))[fn](...args))
        assert.equal(url.pathname, `/v1${route}`)
        assert.deepEqual(Object.fromEntries(url.searchParams), { ...params, token: tokenQuery(session) })
        checked.push(['get', url.pathname])
      }
      const streams = await api('streaming')
      assert.throws(() => streams.hlsArchivePlaylistUrl(7, { start: 1, duration: 86401 }), RangeError)
      const ws = new URL(streams.webrtcWsUrl(7, publicToken))
      assert.equal(ws.protocol, 'wss:')
      assert.equal(ws.pathname, '/v1/cams/7/webrtc')
      assert.equal(ws.searchParams.get('token'), publicToken)
      checked.push(['ws', ws.pathname])
    })

    await t.test('motion photo uses Bearer and Range, not a query token', async () => {
      calls = []
      reply = () => new Response('jpeg', { status: 206, headers: { 'Content-Type': 'image/jpeg' } })
      const blob = await (await api('motion')).fetchMotionEventPhoto(7, { range: 'bytes=0-3', ifRange: '"etag"' })
      assert.equal(blob.type, 'image/jpeg')
      assert.equal(calls[0].url.pathname, '/v1/motion/events/7/photo')
      assert.equal(calls[0].url.search, '')
      assert.equal(calls[0].headers.get('Authorization'), `Bearer ${session}`)
      assert.equal(calls[0].headers.get('Range'), 'bytes=0-3')
      assert.equal(calls[0].headers.get('If-Range'), '"etag"')
      checked.push(['get', calls[0].url.pathname])
    })

    await t.test('partial result and options preserve positional bulk data', async () => {
      calls = []
      const result = { succeeded: [{ id: 7 }], failed: [{ id: 8, error: { error: 'not found' } }] }
      reply = () => json({ cams: result }, '004')
      const cams = await api('cams')
      const patches = [{ name: 'one' }, { name: 'two' }]
      assert.deepEqual(await cams.patchCamsBulk([7, 8], patches, { partial_allowed: true }), result)
      assert.deepEqual(calls[0].body, { data: { cams: patches }, options: { partial_allowed: true } })
      reply = () => json({ cams: result }, '012')
      assert.deepEqual(await cams.deleteCamsBulk([7, 8], { partial_allowed: true }), result)
      assert.deepEqual(calls[1].body, { data: {}, options: { partial_allowed: true } })
    })

    await t.test('list filters, share tokens and errors retain the wire fields', async () => {
      calls = []
      reply = () => json(list('recordings'))
      await (await api('cams')).listRecordings(7, { from: 1, to: 2, search: ['a,b', 'x'], search_column: ['filename', 'id'], filter: 'YWJj', expand: ['a', 'b'] })
      assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { from: '1', to: '2', search: '"a,b",x', search_column: 'filename,id', filter: 'YWJj', expand: 'a,b' })
      reply = () => json({ open: { success: true } })
      await (await api('switches')).openSwitch(7, { shareToken: publicToken })
      assert.equal(calls[1].headers.get('Authorization'), null)
      assert.equal(calls[1].url.searchParams.get('token'), tokenQuery(publicToken))
      reply = () => json({ cams: { failed: [{ id: 7 }] } }, '363', 502, { error: 'Provider unavailable' }, { request_id: 'test-id' })
      await assert.rejects((await api('cams')).deleteCamsBulk([7]), error => {
        assert.equal(error.code, '363')
        assert.equal(error.message, 'Provider unavailable')
        assert.deepEqual(error.data, { cams: { failed: [{ id: 7 }] } })
        assert.deepEqual(error.metadata, { request_id: 'test-id' })
        return true
      })
      assert.equal(calls.length, 3, 'do not repeat a mutation after an API gateway error')
      assert.equal(authStore.getAccessToken(), session)
    })

    await t.test('bulk panel limits imports and excludes read-only devices and the active session', async () => {
      const { bulkResources, parseBulkRows, splitBulkResult } = await api('bulkManagement')
      assert.deepEqual(parseBulkRows('[{"name":"A"}]'), [{ name: 'A' }])
      assert.throws(() => parseBulkRows('[{}, {}]', 1), /1–1/)
      assert.throws(() => parseBulkRows('[null]'), /массив/)
      assert.equal(bulkResources.cams.canWrite({ owner: 1 }, { uid: 2, role: 'user' }), false)
      assert.equal(bulkResources.switches.canWrite({ owner: 1, control_protocol: 'ufanet-smart-home' }, { uid: 1, role: 'admin' }), false)
      assert.equal(bulkResources.sessions.canWrite({ id: 2 }, { uid: 1, sid: null }, 1), false)
      assert.equal(bulkResources.sessions.canWrite({ id: 2 }, { uid: 1, sid: 2 }, 1), false)
      assert.equal(bulkResources.sessions.canWrite({ id: 2 }, { uid: 1, sid: null }, 3), true)
      assert.deepEqual(splitBulkResult([{ id: 1 }]), { succeeded: [{ id: 1 }], failed: [] })
    })

    const file = process.env.ZEROCAMS_OPENAPI_FILE
    if (file) await t.test('every operation in the supplied OpenAPI has a tested adapter', async () => {
      const spec = JSON.parse(await readFile(file, 'utf8'))
      const documented = Object.entries(spec.paths).flatMap(([path, methods]) =>
        Object.entries(methods).filter(([, operation]) => operation.responses).map(([method]) => [method, path]))
      documented.push(...Object.keys(spec['x-websocket']).map(path => ['ws', path]))
      const matches = (pattern, actual) => {
        const template = pattern.split('/')
        const path = actual.split('/')
        return template.length === path.length && template.every((part, i) => part.startsWith('{') || part === path[i])
      }
      const coverage = new Set()
      for (const [method, path] of checked) {
        // Prefer literal routes (e.g. /users/me) over dynamic matches.
        const options = documented.filter(([verb, pattern]) => verb === method && matches(pattern, path))
          .sort((a, b) => a[1].split('{').length - b[1].split('{').length)
        assert.ok(options[0], `unexpected ${method.toUpperCase()} ${path}`)
        coverage.add(options[0].join(' '))
      }
      assert.deepEqual(documented.map(row => row.join(' ')).filter(route => !coverage.has(route)), [])
    })
  } finally {
    globalThis.fetch = originalFetch
    delete globalThis.localStorage
    delete globalThis.window
    await server.close()
  }
})

test('WebRTC sends the answer before nested ICE candidates and terminates ICE with null', async () => {
  const { createWebRTCSignaling } = await import('../src/api/webrtcSignaling.js')
  const sent = []
  const signaling = createWebRTCSignaling(message => sent.push(JSON.parse(message)))
  const candidate = { candidate: 'candidate:test', sdpMid: 'video', sdpMLineIndex: 0, usernameFragment: 'abc' }
  signaling.ice(candidate)
  signaling.ice({ ...candidate, candidate: '' })
  signaling.ice(null)
  assert.deepEqual(sent, [])
  signaling.answer('test-sdp')
  assert.deepEqual(sent, [{ type: 'answer', sdp: 'test-sdp' }, { type: 'ice_candidate', candidate }, { type: 'ice_candidate', candidate: null }])
})
