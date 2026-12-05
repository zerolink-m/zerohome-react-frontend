const EMPTY = {
  data: null, hasRead: false, readError: null, loading: false,
  sending: false, pendingState: null, commandVersion: 0,
}

export function switchControlKey(id, shareToken, sessionToken) {
  return JSON.stringify([String(id), shareToken ? 'share' : 'session', shareToken || sessionToken])
}

export function newerSwitchState(current, incoming) {
  if (!incoming) return current
  if (!current || (incoming.state_updated_at != null &&
      (current.state_updated_at == null || incoming.state_updated_at > current.state_updated_at))) return incoming
  return current
}

export function createSwitchControlStore() {
  const entries = new Map()
  function getEntry(key) {
    if (!entries.has(key)) entries.set(key, { snapshot: EMPTY, listeners: new Set() })
    return entries.get(key)
  }
  function publish(entry, changes) {
    entry.snapshot = { ...entry.snapshot, ...changes }
    for (const listener of entry.listeners) listener()
  }
  function release(key, entry) {
    const { loading, sending } = entry.snapshot
    if (!entry.listeners.size && !loading && !sending) entries.delete(key)
  }

  return {
    getSnapshot: key => entries.get(key)?.snapshot ?? EMPTY,
    subscribe(key, listener) {
      const entry = getEntry(key)
      entry.listeners.add(listener)
      return () => {
        entry.listeners.delete(listener)
        release(key, entry)
      }
    },
    seed(key, data) {
      const entry = entries.get(key)
      if (!entry) return
      const next = newerSwitchState(entry.snapshot.data, data)
      if (next !== entry.snapshot.data) publish(entry, { data: next })
    },
    async read(key, load, retry = false) {
      const entry = entries.get(key)
      if (!entry || entry.snapshot.loading || entry.snapshot.sending || (entry.snapshot.hasRead && !retry)) return
      publish(entry, { loading: true, readError: null })
      try {
        const data = await load()
        const current = entry.snapshot.data
        // The GET is authoritative unless a newer list snapshot already arrived.
        publish(entry, { data: newerSwitchState(data, current), hasRead: true })
      } catch (readError) {
        publish(entry, { readError, hasRead: true })
      } finally {
        publish(entry, { loading: false })
        release(key, entry)
      }
    },
    async run(key, send, { pendingState = null, isSuccess, stateResult = false, invalidatesState } = {}) {
      const entry = entries.get(key)
      if (!entry || entry.snapshot.sending || entry.snapshot.loading) return null
      publish(entry, { sending: true, pendingState })
      try {
        const result = await send()
        if (isSuccess(result)) {
          publish(entry, {
            ...(stateResult ? { data: newerSwitchState(result, entry.snapshot.data), readError: null } : {}),
            commandVersion: entry.snapshot.commandVersion + 1,
          })
        }
        return { result }
      } catch (error) {
        if (invalidatesState?.(error)) publish(entry, { data: null, readError: error, hasRead: true })
        return { error }
      } finally {
        publish(entry, { sending: false, pendingState: null })
        release(key, entry)
      }
    },
  }
}
