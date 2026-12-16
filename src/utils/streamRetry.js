// One pending attempt per player. When offline, wait for online instead of
// repeatedly consuming backoff slots and marking healthy nodes unavailable.
export function scheduleStreamRetry(delayMs, retry) {
  let pending = true
  const timer = setTimeout(run, delayMs)
  window.addEventListener('online', run)
  function cancel() {
    pending = false
    clearTimeout(timer)
    window.removeEventListener('online', run)
  }
  function run() {
    if (!pending || navigator.onLine === false) return
    cancel()
    retry()
  }
  return cancel
}
