import { useEffect, useEffectEvent, useState } from 'react'
import { getState } from '../api/authStore'
import { describeApiError } from '../api/client'
import { isDeviceAccessDenied } from '../utils/deviceAccess'
import { useLoadGate } from './useLoadGate'
import { useRecoveryRetry } from './useRecoveryRetry'

export function isRecoverableRead(error) {
  if (!error || isDeviceAccessDenied(error)) return false
  return error.httpStatus === 0 || error.httpStatus === 408 || error.httpStatus >= 500 ||
    error.name === 'TimeoutError' || (error instanceof TypeError && /fetch|network/i.test(error.message))
}

// Detail components are keyed by account and route. Only retry failed initial
// reads: applying a successful response again would reset editable fields.
export function useDetailRead(uid, id, read, apply, onDenied) {
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const gate = useLoadGate(loading, error && describeApiError(error))
  const accept = useEffectEvent(apply)
  const deny = useEffectEvent(onDenied)

  function retry() {
    setError(null)
    setLoading(true)
    setAttempt(value => value + 1)
  }
  useRecoveryRetry(isRecoverableRead(error), retry)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const data = await read(id)
        if (active && getState().uid === uid) accept(data)
      } catch (failure) {
        if (!active || getState().uid !== uid) return
        if (isDeviceAccessDenied(failure)) deny(failure)
        else setError(failure)
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [uid, id, read, attempt])

  return { gate, retry }
}
