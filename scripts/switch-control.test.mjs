import test from 'node:test'
import assert from 'node:assert/strict'
import { createSwitchControlStore, switchControlKey } from '../src/utils/switchControlStore.js'

const sessionKey = id => switchControlKey(id, null, 'session-token')
const stateAt = (state, state_updated_at) => ({ state, state_updated_at })
const stateWrite = {
  pendingState: 1,
  stateResult: true,
  isSuccess: result => result?.state === 0 || result?.state === 1,
}
const openWrite = { isSuccess: result => result?.success === true }

function watch(store, key) {
  const snapshots = []
  const unsubscribe = store.subscribe(key, () => snapshots.push(store.getSnapshot(key)))
  return { snapshots, unsubscribe }
}

test('duplicate cards share pending state, the confirmed response, and the command lock', async () => {
  const store = createSwitchControlStore()
  const firstKey = sessionKey(50)
  const secondKey = sessionKey('50')
  const first = watch(store, firstKey)
  const second = watch(store, secondKey)
  store.seed(firstKey, stateAt(0, 100))
  const pending = Promise.withResolvers()
  const command = store.run(firstKey, () => pending.promise, stateWrite)

  assert.equal(second.snapshots.at(-1).pendingState, 1)
  assert.equal(second.snapshots.at(-1).sending, true)
  assert.equal(await store.run(secondKey, () => assert.fail('duplicate state POST'), stateWrite), null)
  assert.equal(await store.run(secondKey, () => assert.fail('overlapping open POST'), openWrite), null)

  pending.resolve(stateAt(1, 101))
  await command
  assert.deepEqual(first.snapshots, second.snapshots)
  assert.deepEqual(second.snapshots.at(-1).data, stateAt(1, 101))
  assert.equal(second.snapshots.at(-1).commandVersion, 1)
  assert.equal(second.snapshots.at(-1).sending, false)
  assert.equal(second.snapshots.at(-1).pendingState, null)

  store.seed(firstKey, stateAt(0, 101))
  assert.deepEqual(store.getSnapshot(secondKey).data, stateAt(1, 101), 'equal timestamps keep the confirmed write')
  store.seed(firstKey, stateAt(0, 102))
  assert.deepEqual(store.getSnapshot(secondKey).data, stateAt(0, 102))
  first.unsubscribe()
  second.unsubscribe()
  assert.equal(store.getSnapshot(firstKey).data, null, 'unused credentials and state are discarded')
})

test('a rejected write rolls back to the freshest shared state without notifying activity', async () => {
  const store = createSwitchControlStore()
  const key = sessionKey(50)
  watch(store, key)
  store.seed(key, stateAt(0, 100))
  const pending = Promise.withResolvers()
  const command = store.run(key, () => pending.promise, stateWrite)
  store.seed(key, stateAt(0, 102))
  const error = new Error('device offline')
  pending.reject(error)
  assert.deepEqual(await command, { error })
  assert.deepEqual(store.getSnapshot(key).data, stateAt(0, 102))
  assert.equal(store.getSnapshot(key).pendingState, null)
  assert.equal(store.getSnapshot(key).commandVersion, 0)
})

test('only a confirmed open notifies activity consumers; its lock survives remount', async () => {
  const store = createSwitchControlStore()
  const key = sessionKey(50)
  const original = watch(store, key)
  const pending = Promise.withResolvers()
  const command = store.run(key, () => pending.promise, openWrite)
  original.unsubscribe()
  watch(store, key)
  assert.equal(store.getSnapshot(key).sending, true)
  assert.equal(await store.run(key, () => assert.fail('duplicate open POST'), openWrite), null)
  pending.resolve({ success: false })
  await command
  assert.equal(store.getSnapshot(key).commandVersion, 0)
  await store.run(key, async () => ({ success: true }), openWrite)
  assert.equal(store.getSnapshot(key).commandVersion, 1)
})

test('reads deduplicate and late results stay in their device/authorization scope', async () => {
  const store = createSwitchControlStore()
  const oldLink = switchControlKey(50, 'old-share', null)
  const original = watch(store, oldLink)
  const pending = Promise.withResolvers()
  const read = store.read(oldLink, () => pending.promise)
  await store.read(oldLink, () => assert.fail('duplicate GET'))
  original.unsubscribe()

  const otherKeys = [
    switchControlKey(50, 'new-share', null),
    switchControlKey(50, null, 'old-share'),
    switchControlKey(50, null, 'another-session'),
    switchControlKey(51, 'old-share', null),
  ]
  otherKeys.forEach(key => watch(store, key))
  const newLink = otherKeys[0]
  await store.read(newLink, async () => stateAt(0, 103))
  pending.resolve(stateAt(1, 104))
  await read

  assert.equal(store.getSnapshot(oldLink).data, null)
  assert.deepEqual(store.getSnapshot(newLink).data, stateAt(0, 103))
  otherKeys.slice(1).forEach(key => assert.equal(store.getSnapshot(key).data, null))
  await store.read(newLink, () => assert.fail('successful GET should be reused'))
})

test('a shared read error can be retried without remounting', async () => {
  const store = createSwitchControlStore()
  const key = sessionKey(50)
  watch(store, key)
  const error = new Error('short interruption')
  await store.read(key, async () => { throw error })
  assert.equal(store.getSnapshot(key).readError, error)
  assert.equal(store.getSnapshot(key).hasRead, true)
  await store.read(key, async () => stateAt(0, 105), true)
  assert.equal(store.getSnapshot(key).readError, null)
  assert.deepEqual(store.getSnapshot(key).data, stateAt(0, 105))
})
