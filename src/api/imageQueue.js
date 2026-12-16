// Each caller owns its cancellation, but matching callers share one transport.
export function createImageQueue(limit) {
  const jobs = new Map()
  const waiting = new Set()
  let active = 0

  async function run(job) {
    active++
    try {
      const result = await job.load(job.controller.signal)
      for (const subscriber of job.subscribers) subscriber.resolve(result)
    } catch (error) {
      for (const subscriber of job.subscribers) subscriber.reject(error)
    } finally {
      if (jobs.get(job.key) === job) jobs.delete(job.key)
      for (const subscriber of job.subscribers) subscriber.cleanup()
      active--
      drain()
    }
  }

  function drain() {
    while (active < limit() && waiting.size) {
      // Re-evaluate visibility when a slot opens: the user may have scrolled.
      // A duplicate in Favorites and the catalog is visible if either card is.
      let job = waiting.values().next().value
      for (const candidate of waiting) {
        if (Array.from(candidate.subscribers).some(subscriber => subscriber.isVisible?.())) {
          job = candidate
          break
        }
      }
      waiting.delete(job)
      void run(job)
    }
  }

  return (key, signal, load, isVisible) => new Promise((resolve, reject) => {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Image request aborted', 'AbortError')
    let job = jobs.get(key)
    if (!job) {
      job = { key, load, controller: new AbortController(), subscribers: new Set() }
      jobs.set(key, job)
      waiting.add(job)
    }
    const subscriber = { resolve, reject, isVisible, cleanup: () => signal?.removeEventListener('abort', cancel) }
    function cancel() {
      job.subscribers.delete(subscriber)
      reject(signal.reason)
      if (job.subscribers.size) return
      jobs.delete(key)
      waiting.delete(job)
      job.controller.abort()
    }
    job.subscribers.add(subscriber)
    signal?.addEventListener('abort', cancel, { once: true })
    drain()
  })
}

export const queueSnapshot = createImageQueue(() => {
  const network = globalThis.navigator?.connection
  return network?.saveData || ['slow-2g', '2g', '3g'].includes(network?.effectiveType) ? 2 : 5
})
export const queuePhoto = createImageQueue(() => 3)
