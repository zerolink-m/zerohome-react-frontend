import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { getState, subscribe as subscribeAuth } from '../api/authStore'
import { getSwitch, openSwitch, setSwitchState } from '../api/switches'
import { isDeviceAccessDenied } from '../utils/deviceAccess'
import { createSwitchControlStore, newerSwitchState, switchControlKey } from '../utils/switchControlStore'

const controls = createSwitchControlStore()
const noAuthSubscription = () => () => {}
const noSession = () => null
function getSessionIdentity() {
  const { accessToken, sessionToken } = getState()
  return accessToken || sessionToken
}

function stateFields(device) {
  return { state: device?.state ?? null, state_updated_at: device?.state_updated_at ?? null }
}

export function useSwitchControl(switchId, shareToken, initialData) {
  const session = useSyncExternalStore(shareToken ? noAuthSubscription : subscribeAuth, shareToken ? noSession : getSessionIdentity)
  const key = switchControlKey(switchId, shareToken, session)
  const subscribe = useCallback(listener => controls.subscribe(key, listener), [key])
  const getSnapshot = useCallback(() => controls.getSnapshot(key), [key])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const activeKey = useRef(null)

  useLayoutEffect(() => {
    activeKey.current = key
    return () => { activeKey.current = null }
  }, [key])

  // A response can update its own shared entry, but not a different route/session's UI.
  const isCurrent = useCallback(() => activeKey.current === key &&
    (!!shareToken || session === getSessionIdentity()), [key, shareToken, session])

  const hasSeed = initialData != null
  const { state, state_updated_at } = stateFields(initialData)
  useEffect(() => {
    if (hasSeed) controls.seed(key, { state, state_updated_at })
  }, [key, hasSeed, state, state_updated_at])

  const read = useCallback((retry = false) => {
    if (isCurrent()) return controls.read(key, async () => stateFields(await getSwitch(switchId, { shareToken })), retry)
  }, [key, switchId, shareToken, isCurrent])

  function writeState(next) {
    if (!isCurrent()) return null
    return controls.run(key, () => setSwitchState(switchId, next, { shareToken }), {
      pendingState: next,
      stateResult: true,
      isSuccess: result => result?.state === 0 || result?.state === 1,
      // A lost response is not confirmation of either the previous or the new state.
      invalidatesState: error => isDeviceAccessDenied(error) || error?.httpStatus === 0 || error?.httpStatus >= 500,
    })
  }

  function open() {
    if (!isCurrent()) return null
    return controls.run(key, () => openSwitch(switchId, { shareToken }), {
      isSuccess: result => result?.success === true,
    })
  }

  const data = newerSwitchState(snapshot.data, hasSeed ? { state, state_updated_at } : null)
  return { ...snapshot, data, key, read, writeState, open, isCurrent }
}
