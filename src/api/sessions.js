import { request, optionalWriteBody } from './client'
import { bulkResource } from './bulk'
import { buildQuery, normalizeList } from './pagination'

// Префикс /v1/users/{user_id}/sessions: доступ — self/admin.
export function listSessions(userId, filter) {
  return request(`/users/${userId}/sessions${buildQuery(filter, { allowExpand: false })}`).then(data => normalizeList(data, 'sessions'))
}

export function getSession(userId, id) {
  return request(`/users/${userId}/sessions/${id}`).then(data => data.session)
}

export function deleteSession(userId, id, options) {
  return request(`/users/${userId}/sessions/${id}`, { method: 'DELETE', body: optionalWriteBody(options) }).then(data => data.session)
}

export function getSessionsBulk(userId, ids) {
  return bulkResource(`/users/${userId}/sessions`, 'sessions').get(ids)
}

export function deleteSessionsBulk(userId, ids, options) {
  return bulkResource(`/users/${userId}/sessions`, 'sessions').delete(ids, options)
}
