import { createServerPool, resolveServers } from '../utils/serverPool'
import { cancelHealthRound, checkServerHealth } from '../utils/serverHealth'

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

const browser = globalThis.window
const page = globalThis.document
const offline = () => browser?.navigator?.onLine === false
const paused = () => offline() || page?.visibilityState === 'hidden'
let outage = false
let recoveryTimer
let pending
let retryAt = 0
let backoff = 1000
let lastFailure = -Infinity
// /health may recover before /cams. Permit two more confirmed UI retries,
// but don't loop forever if one route stays broken on otherwise healthy nodes.
const eventDelays = [0, 2000, 5000]
let eventCount = 0
let nextEventAt = 0
let failedRead = null

function resetNotifications(read = null) {
  eventCount = 0
  nextEventAt = 0
  failedRead = read
}

export function confirmRead(path) {
  if (failedRead === path.split('?', 1)[0]) resetNotifications()
}

function scheduleRecovery() {
  if (!browser?.dispatchEvent || !outage || pending || recoveryTimer || paused()) return
  const due = hasAvailableServer('http') ? Math.max(retryAt, nextEventAt) : retryAt
  recoveryTimer = setTimeout(probePool, Math.max(500, due - Date.now()))
}

// A grid shares one budget, not one per card. Only a failure after the last
// confirmation can arm the next probe. Unrelated API successes cannot refill it.
let lastImageFailure = -Infinity
let imageRounds = 0
let imagePending = false
export function reportImageFailure() {
  const now = Date.now()
  if (now - lastImageFailure > 60_000) {
    imageRounds = 0
    imagePending = false
  }
  lastImageFailure = now
  if (imagePending || imageRounds >= eventDelays.length) return
  imagePending = true
  reportNetworkFailure()
}

// Report only terminal transport failures, not each attempt or API rejection.
export function reportNetworkFailure(readPath) {
  const now = Date.now()
  if (now - lastFailure > 60_000) resetNotifications()
  if (typeof readPath === 'string') failedRead ??= readPath.split('?', 1)[0]
  lastFailure = now
  outage = true
  scheduleRecovery()
}

function probePool() {
  clearTimeout(recoveryTimer)
  recoveryTimer = null
  if (paused()) return Promise.resolve(false)
  if (pending) return pending.promise
  if (Date.now() < retryAt) {
    scheduleRecovery()
    return Promise.resolve(false)
  }
  // Wake blocked callers after the first confirmed node, not the slowest probe.
  let resolve
  const promise = new Promise(done => { resolve = done })
  const round = { promise, resolve }
  pending = round
  checkServerHealth({ servers, recovery: true, timeoutMs: serverSettings.healthcheck.timeoutMs, onHealthy: markServerRecovered }).then(confirmed => {
    if (pending !== round) return
    pending = null
    resolve(false)
    if (!outage || paused()) return
    if (!confirmed) resetNotifications(failedRead)
    retryAt = Date.now() + backoff
    backoff = Math.min(backoff * 2, 5000)
    scheduleRecovery()
  })
  return promise
}

export function recoverHttpPool() {
  reportNetworkFailure()
  return probePool()
}

export function markServerFailed(address, protocol) {
  if (!serverSettings.failover.enabled || offline()) return
  pool.fail(address, protocol)
  emit()
  if (protocol === 'http' && !hasAvailableServer('http')) reportNetworkFailure()
}

export function markMediaServerFailed(address) {
  if (serverSettings.failover.enabled && !offline()) pool.fail(address, 'media')
  reportNetworkFailure()
}

export function markServerRecovered(address, protocol) {
  if (pool.recover(address, protocol)) emit()
  if (protocol !== 'http' || !outage || offline()) return
  outage = false
  clearTimeout(recoveryTimer)
  recoveryTimer = null
  retryAt = 0
  backoff = 1000
  pending?.resolve(true)
  pending = null
  if (eventCount >= eventDelays.length) {
    imagePending = false
    imageRounds = eventDelays.length
    return
  }
  if (Date.now() < nextEventAt) {
    outage = true
    scheduleRecovery()
    return
  }
  if (imagePending) {
    imageRounds++
    imagePending = false
  }
  eventCount++
  nextEventAt = Date.now() + (eventDelays[eventCount] ?? 0)
  browser?.dispatchEvent?.(new Event('zc:network-recovered'))
}

function suspendRecovery() {
  clearTimeout(recoveryTimer)
  recoveryTimer = null
  pending?.resolve(false)
  pending = null
  cancelHealthRound(servers)
}
function resumeRecovery() {
  if (paused() || !outage) return
  retryAt = 0
  void probePool()
}
function wentOffline() {
  suspendRecovery()
  imageRounds = 0
  imagePending = false
  resetNotifications()
  reportNetworkFailure()
}
function visibilityChanged() {
  if (paused()) suspendRecovery()
  else resumeRecovery()
}

browser?.addEventListener('offline', wentOffline)
browser?.addEventListener('online', resumeRecovery)
page?.addEventListener('visibilitychange', visibilityChanged)
if (offline()) wentOffline()
if (import.meta.hot) import.meta.hot.dispose(() => {
  suspendRecovery()
  browser?.removeEventListener('offline', wentOffline)
  browser?.removeEventListener('online', resumeRecovery)
  page?.removeEventListener('visibilitychange', visibilityChanged)
})

export const selectServer = (protocol, options) => pool.select(protocol, options)
export const hasAvailableServer = protocol => pool.select(protocol, { advance: false }) != null

// URLs built during render must be stable; only actual requests/player starts consume a turn.
export function getBaseUrl() {
  return (pool.select('http', { advance: false }) ?? servers.find(server => server.supported.includes('http'))).address
}

export function chooseMediaServer(exclude) {
  return pool.select('http', { exclude, lane: 'media' })?.address
    ?? pool.select('http', { lane: 'media' })?.address
    ?? pool.select('http', { exclude, lane: 'media-fallback' })?.address
    ?? getBaseUrl()
}

export function websocketBase(address) {
  const url = new URL(address)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}
