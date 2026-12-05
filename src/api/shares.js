import { request, wrapBody } from './client'
import { buildQuery, normalizeList } from './pagination'
import { bulkResource } from './bulk'

export const { get: getSharesBulk, create: createSharesBulk, delete: deleteSharesBulk } = bulkResource('/sharings', 'sharings')

// The creation response includes the token; reads only return metadata.
export function createShare({ device_type, device_id, type, filename, ttl_seconds }, options) {
  const body = { device_type, device_id: Number(device_id), type, filename, ttl_seconds }
  return request('/sharings', { method: 'POST', body: wrapBody('sharing', body, options) }).then(data => data.sharing)
}

export function listShares(filter = {}) {
  return request(`/sharings${buildQuery(filter)}`).then(data => normalizeList(data, 'sharings'))
}

export function getShare(shareId) {
  return request(`/sharings/${shareId}`).then(data => data.sharing)
}

export function deleteShare(shareId) {
  return request(`/sharings/${shareId}`, { method: 'DELETE' }).then(data => data.sharing)
}
