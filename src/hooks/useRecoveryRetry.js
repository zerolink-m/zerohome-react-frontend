import { useEffect, useEffectEvent } from 'react'

// Only re-run failed reads. A successful health probe must not re-submit forms
// or disturb a page that has already recovered through a manual retry.
export function useRecoveryRetry(failed, retry) {
  const enabled = Boolean(failed)
  const onRecovery = useEffectEvent(() => { if (enabled) retry() })
  useEffect(() => {
    if (!enabled) return
    const recover = () => onRecovery()
    window.addEventListener('zc:network-recovered', recover)
    return () => window.removeEventListener('zc:network-recovered', recover)
  }, [enabled])
}
