import { createServerPool, resolveServers } from '../utils/serverPool'

export const serverSettings = resolveServers(__SERVERS__, globalThis.location?.origin)
export const servers = serverSettings.servers
const pool = createServerPool(serverSettings)
const listeners = new Set()
const primaryPriority = Math.min(...servers.filter(server => server.supported.includes('http')).map(server => server.priority))

export function getHostState() {
  const server = pool.select('http', { advance: false })
  return { onBackup: server != null && server.priority > primaryPriority }
}

export function subscribeHost(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emit() {
  const state = getHostState()
  listeners.forEach(listener => listener(state))
}

export function markServerFailed(address, protocol) {
  if (!serverSettings.failover.enabled) return
  pool.fail(address, protocol)
  emit()
}

export function markServerRecovered(address, protocol) {
  if (pool.recover(address, protocol)) emit()
}

export const selectServer = (protocol, options) => pool.select(protocol, options)
export const hasAvailableServer = protocol => pool.select(protocol, { advance: false }) != null

// URLs built during render must be stable; only actual requests/player starts consume a turn.
export function getBaseUrl() {
  return (pool.select('http', { advance: false }) ?? servers.find(server => server.supported.includes('http'))).address
}

export function chooseMediaServer(exclude) {
  return pool.select('http', { exclude })?.address ?? pool.select('http')?.address ?? getBaseUrl()
}

export function websocketBase(address) {
  const url = new URL(address)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
