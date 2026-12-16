const PROTOCOLS = ['http', 'websocket']
const STRATEGIES = ['round-robin', 'weighted-round-robin']
const MAX_TIMER_MS = 2_147_483_647

function parseServerSettings(value, invalid) {
  function section(key) {
    const item = value[key]
    if (item === undefined) return {}
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid(`${key} must be an object`)
    return item
  }
  function flag(input, key, fallback) {
    if (input === undefined) return fallback
    if (typeof input !== 'boolean') invalid(`${key} must be a boolean`)
    return input
  }
  function integer(input, key, fallback, min = 1, max = MAX_TIMER_MS) {
    if (input === undefined) return fallback
    if (!Number.isSafeInteger(input) || input < min || input > max) invalid(`${key} must be an integer between ${min} and ${max}`)
    return input
  }

  const healthcheck = section('healthcheck')
  const failover = section('failover')
  const websocket = section('websocket')
  const reconnectDelayMs = integer(websocket.reconnectDelayMs, 'websocket.reconnectDelayMs', 500)
  const maxReconnectDelayMs = integer(websocket.maxReconnectDelayMs, 'websocket.maxReconnectDelayMs', 10000)
  if (maxReconnectDelayMs < reconnectDelayMs) invalid('websocket.maxReconnectDelayMs must be at least reconnectDelayMs')

  return {
    keepalive: flag(value.keepalive, 'keepalive', false),
    healthcheck: {
      intervalMs: integer(healthcheck.intervalMs, 'healthcheck.intervalMs', 30000, 1000),
      timeoutMs: integer(healthcheck.timeoutMs, 'healthcheck.timeoutMs', 3000),
    },
    failover: {
      enabled: flag(failover.enabled, 'failover.enabled', true),
      requestTimeoutMs: integer(failover.requestTimeoutMs, 'failover.requestTimeoutMs', 9000),
      totalTimeoutMs: integer(failover.totalTimeoutMs, 'failover.totalTimeoutMs', null),
      maxAttempts: integer(failover.maxAttempts, 'failover.maxAttempts', null),
      cooldownMs: integer(failover.cooldownMs, 'failover.cooldownMs', 60000, 0),
    },
    websocket: {
      connectTimeoutMs: integer(websocket.connectTimeoutMs, 'websocket.connectTimeoutMs', 15000),
      reconnectDelayMs,
      maxReconnectDelayMs,
    },
  }
}

export function parseServers(raw) {
  const invalid = (message) => { throw new Error(`SERVERS: ${message}`) }
  if (!raw) invalid('set the server configuration before building or starting Vite')
  let value
  try { value = JSON.parse(raw) } catch { invalid('expected valid JSON') }
  if (!STRATEGIES.includes(value?.strategy)) invalid('strategy must be round-robin or weighted-round-robin')
  if (!Array.isArray(value.servers) || !value.servers.length) invalid('servers must be a non-empty array')
  const seen = new Set()
  const servers = value.servers.map((item, index) => {
    const label = `servers[${index}]`
    const rawAddress = item?.address
    const addressError = `${label}.address must be an HTTP(S) URL or a root-relative path without credentials, query or fragment`
    if (typeof rawAddress !== 'string' || /[\\?#\u0000- \u007f]/.test(rawAddress)) invalid(addressError)
    const relative = /^\/(?!\/)/.test(rawAddress)
    if (!relative && !/^https?:\/\//i.test(rawAddress)) invalid(addressError)
    let url
    try { url = relative ? new URL(rawAddress, 'https://relative.invalid') : new URL(rawAddress) } catch { invalid(addressError) }
    if (url.username || url.password || (relative && url.pathname.startsWith('//'))) invalid(addressError)
    const path = url.pathname.replace(/\/+$/, '')
    const address = relative ? (path || '/') : `${url.origin}${path}`
    if (seen.has(address)) invalid(`${label}.address is duplicated`)
    seen.add(address)
    const { supported = PROTOCOLS, priority = 0, weight = 1 } = item
    if (!Array.isArray(supported) || !supported.length || supported.some(protocol => !PROTOCOLS.includes(protocol))) invalid(`${label}.supported must contain http or websocket`)
    if (!Number.isSafeInteger(priority) || priority < 0) invalid(`${label}.priority must be a non-negative integer`)
    if (!Number.isSafeInteger(weight) || weight < 1 || weight > 10000) invalid(`${label}.weight must be an integer between 1 and 10000`)
    return { address, supported: [...new Set(supported)], priority, weight }
  })
  if (!servers.some(server => server.supported.includes('http'))) invalid('at least one server must support http')
  return { strategy: value.strategy, servers, ...parseServerSettings(value, invalid) }
}

// Vite cannot know the public origin at build time: resolve same-origin entries in the browser.
export function resolveServers(config, origin) {
  const seen = new Set()
  const servers = config.servers.map(server => {
    let { address } = server
    if (address.startsWith('/')) {
      if (!/^https?:\/\//i.test(origin ?? '')) throw new Error('SERVERS: relative addresses require an HTTP(S) page origin')
      address = `${new URL(origin).origin}${address === '/' ? '' : address}`
    }
    if (seen.has(address)) throw new Error('SERVERS: server addresses resolve to the same endpoint')
    seen.add(address)
    return { ...server, address }
  })
  return { ...config, servers }
}

export function createServerPool(config, { now = Date.now, cooldown = config.failover?.cooldownMs ?? 60_000 } = {}) {
  const unhealthy = new Map()
  const scores = new Map()
  const stateKey = (address, protocol) => `${protocol} ${address}`
  const available = (address, protocol) => (unhealthy.get(stateKey(address, protocol)) ?? -Infinity) <= now()
  const eligible = (protocol, excluded, lane) => config.servers.filter(server =>
    server.supported.includes(protocol) && !excluded?.has(server.address) &&
    available(server.address, protocol) && (lane !== 'media' || available(server.address, 'media')))

  function select(protocol, { exclude, advance = true, lane = 'default' } = {}) {
    const candidates = eligible(protocol, exclude, lane)
    if (!candidates.length) return null
    const priority = Math.min(...candidates.map(server => server.priority))
    const group = candidates.filter(server => server.priority === priority)
    if (!advance || group.length === 1) return group[0]
    // Smooth weighted RR: keep independent counters for each protocol and group.
    const groupKey = `${protocol} ${priority} ${lane}`
    let state = scores.get(groupKey)
    if (!state || state.members.length !== group.length || group.some((server, index) => server !== state.members[index])) {
      state = { members: group, values: new Map() }
      if (!exclude?.size) scores.set(groupKey, state)
    }
    let chosen = group[0], total = 0
    for (const server of group) {
      const weight = config.strategy === 'weighted-round-robin' ? server.weight : 1
      total += weight
      const score = (state.values.get(server) || 0) + weight
      state.values.set(server, score)
      if (score > state.values.get(chosen)) chosen = server
    }
    state.values.set(chosen, state.values.get(chosen) - total)
    return chosen
  }

  function fail(address, protocol) { unhealthy.set(stateKey(address, protocol), now() + cooldown) }
  function recover(address, protocol) { return unhealthy.delete(stateKey(address, protocol)) }
  return { select, fail, recover }
}
