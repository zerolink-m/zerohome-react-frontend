import { request, wrapBody } from './client'
import { buildQuery, normalizeList } from './pagination'
import { bulkResource } from './bulk'

export const { get: getSharesBulk, create: createSharesBulk, delete: deleteSharesBulk } = bulkResource('/shares', 'shares')

// POST /v1/shares — создать share-ссылку. data.share =
// { id, type, device_type, device_id, filename, token, expires_at }.
export function createShare({ device_type, device_id, type, filename, ttl_seconds }, options) {
  const body = { device_type, device_id: Number(device_id), type, filename, ttl_seconds }
  return request('/shares', { method: 'POST', body: wrapBody('share', body, options) }).then(data => data.share)
}

// GET /v1/shares — список share-ссылок пользователя (admin — все).
// Условия по device_type/device_id передаются через общий list-query.
export function listShares(filter = {}) {
  return request(`/shares${buildQuery(filter)}`).then(data => normalizeList(data, 'shares'))
}

// GET returns metadata only, never the creation token.
export function getShare(shareId) {
  return request(`/shares/${shareId}`).then(data => data.share)
}

// DELETE /v1/shares/{id} — отозвать ссылку.
export function deleteShare(shareId) {
  return request(`/shares/${shareId}`, { method: 'DELETE' }).then(data => data.share)
}
