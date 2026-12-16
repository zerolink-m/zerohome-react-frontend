import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { getConfig } from '../api/config'
import { markServerFailed, markServerRecovered, serverSettings } from '../api/endpoints'
import { startServerHealthChecks } from '../utils/serverHealth'

const HealthContext = createContext(null)

const POLL_INTERVAL_MS = 60_000

export function HealthProvider({ children }) {
  const [state, setState] = useState({
    online: null,
    version: null,
    checking: false,
    lastCheckedAt: null,
  })
  const generation = useRef(0)

  const checkNow = useCallback(async () => {
    const id = ++generation.current
    setState(s => ({ ...s, checking: true }))
    try {
      const { version } = await getConfig()
      if (id === generation.current) setState({ online: true, version, checking: false, lastCheckedAt: Date.now() })
    } catch {
      if (id === generation.current) setState(s => ({ ...s, online: false, checking: false, lastCheckedAt: Date.now() }))
    }
  }, [])

  useEffect(() => {
    const offline = () => {
      generation.current++
      setState(s => ({ ...s, online: false, checking: false }))
    }
    const recovered = () => {
      generation.current++
      setState(s => ({ ...s, online: true, checking: false, lastCheckedAt: Date.now() }))
    }
    window.addEventListener('offline', offline)
    window.addEventListener('zc:network-recovered', recovered)
    checkNow()
    const timer = setInterval(checkNow, POLL_INTERVAL_MS)
    return () => {
      generation.current++
      clearInterval(timer)
      window.removeEventListener('offline', offline)
      window.removeEventListener('zc:network-recovered', recovered)
    }
  }, [checkNow])

  useEffect(() => {
    if (!serverSettings.keepalive) return
    return startServerHealthChecks({
      servers: serverSettings.servers,
      ...serverSettings.healthcheck,
      onHealthy: markServerRecovered,
      onUnhealthy: markServerFailed,
    })
  }, [])

  const value = { ...state, checkNow }

  return <HealthContext.Provider value={value}>{children}</HealthContext.Provider>
}

export function useBackendHealth() {
  const ctx = useContext(HealthContext)
  if (!ctx) throw new Error('useBackendHealth должен использоваться внутри HealthProvider')
  return ctx
}
