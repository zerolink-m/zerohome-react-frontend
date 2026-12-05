import { request, wrapBody } from './client'
import { buildQuery, normalizeList } from './pagination'
import { bulkResource } from './bulk'

export const { get: getConnectionsBulk, create: createConnectionsBulk, patch: patchConnectionsBulk, delete: deleteConnectionsBulk } = bulkResource('/connections', 'connections')

export function canManageConnection(connection, { uid, role }) {
  return Boolean(connection && (role === 'admin' || (uid != null && String(connection.uid) === String(uid))))
}

// Список допустимых Tuya-эндпоинтов (см. API.md): код региона или полный hostname.
export const TUYA_ENDPOINTS = [
  { value: 'eu', label: 'EU (eu)' },
  { value: 'eu-w', label: 'EU West (eu-w)' },
  { value: 'us', label: 'US (us)' },
  { value: 'us-e', label: 'US East (us-e)' },
  { value: 'cn', label: 'CN (cn)' },
  { value: 'in', label: 'IN (in)' },
  { value: 'sg', label: 'SG (sg)' },
]

export function listConnections(filter) {
  return request(`/connections${buildQuery(filter, { allowExpand: false })}`).then(data => normalizeList(data, 'connections'))
}

export function getConnection(id) {
  return request(`/connections/${id}`).then(data => data.connection)
}

// POST /v1/connections — data.connection в ответе создания.
export function createConnection(body, options) {
  return request('/connections', { method: 'POST', body: wrapBody('connection', body, options) }).then(data => data.connection)
}

export function patchConnection(id, body, options) {
  return request(`/connections/${id}`, { method: 'PATCH', body: wrapBody('connection', body, options) }).then(data => data.connection)
}

export function deleteConnection(id) {
  return request(`/connections/${id}`, { method: 'DELETE' }).then(data => data.connection)
}

export function syncConnection(id) {
  return request(`/connections/${id}/sync`, { method: 'POST' }).then(data => data.connection)
}
