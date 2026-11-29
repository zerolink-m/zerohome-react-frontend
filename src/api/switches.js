import { request, encodeQueryToken, wrapBody, omitNull } from './client'
import { pushSettingsPatch } from './cams'
import { buildQuery, normalizeList } from './pagination'
import { bulkResource } from './bulk'

export const { get: getSwitchesBulk, create: createSwitchesBulk, patch: patchSwitchesBulk, delete: deleteSwitchesBulk } = bulkResource('/switches', 'switches')

export function listSwitches(filter) {
  return request(`/switches${buildQuery(filter)}`).then(data => normalizeList(data, 'switches'))
}

export function flattenSwitches(items) {
  const byId = new Map()
  function visit(rows) {
    for (const row of rows) {
      const id = String(row.id)
      if (byId.has(id)) continue
      byId.set(id, row)
      if (Array.isArray(row.children)) visit(row.children)
    }
  }
  visit(items)
  return [...byId.values()]
}

export function getSwitch(id) {
  return request(`/switches/${id}`).then(data => data.switch)
}

export function createSwitch(body, options) {
  return request('/switches', { method: 'POST', body: wrapBody('switch', omitNull(body), options) }).then(data => data.switch)
}

export function patchSwitch(id, body, options) {
  return request(`/switches/${id}`, { method: 'PATCH', body: wrapBody('switch', body, options) }).then(data => data.switch)
}

export function deleteSwitch(id) {
  return request(`/switches/${id}`, { method: 'DELETE' }).then(data => data.switch)
}

export function getSwitchState(id, { shareToken } = {}) {
  if (shareToken) {
    const params = new URLSearchParams({ token: encodeQueryToken(shareToken) })
    return request(`/switches/${id}/state?${params.toString()}`, { auth: false }).then(data => data.state)
  }
  return request(`/switches/${id}/state`).then(data => data.state)
}

export function setSwitchState(id, state, { shareToken, ...options } = {}) {
  if (shareToken) {
    const params = new URLSearchParams({ token: encodeQueryToken(shareToken) })
    return request(`/switches/${id}/state?${params.toString()}`, { method: 'POST', body: wrapBody('state', { state }, Object.keys(options).length ? options : undefined), auth: false }).then(data => data.state)
  }
  return request(`/switches/${id}/state`, { method: 'POST', body: wrapBody('state', { state }, Object.keys(options).length ? options : undefined) }).then(data => data.state)
}

// POST /v1/switches/{id}/open is a separate action and has no request body.
export function openSwitch(id, { shareToken } = {}) {
  const path = `/switches/${id}/open`
  const suffix = shareToken ? `?${new URLSearchParams({ token: encodeQueryToken(shareToken) })}` : ''
  return request(`${path}${suffix}`, { method: 'POST', auth: !shareToken }).then(data => data.open)
}

// Push settings for switches
export function getSwitchPushSettings(switchId) {
  return request(`/switches/${switchId}/push-settings`).then(data => data.push_settings)
}

export function patchSwitchPushSettings(switchId, body, options) {
  return request(`/switches/${switchId}/push-settings`, { method: 'PATCH', body: wrapBody('push_settings', pushSettingsPatch(body), options) }).then(data => data.push_settings)
}
