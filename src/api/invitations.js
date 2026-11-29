import { request, wrapBody, optionalWriteBody } from './client'
import { bulkResource } from './bulk'
import { buildQuery, normalizeList, LIMIT_MAX } from './pagination'

export const { get: getInvitationsBulk, create: createInvitationsBulk, delete: deleteInvitationsBulk } = bulkResource('/invitations', 'invitations')

// POST /v1/invitations — создать приглашение. data.invitation (status = pending).
export function createInvitation({ device_type, device_id, email }, options) {
  return request('/invitations', { method: 'POST', body: wrapBody('invitation', { device_type, device_id, email }, options) })
    .then(data => data.invitation)
}

// GET /v1/invitations — список: отправленные + полученные по email (admin — все).
// Условия по device_type/device_id передаются через общий list-query.
export function listInvitations(filter = { limit: LIMIT_MAX }) {
  return request(`/invitations${buildQuery(filter)}`).then(data => normalizeList(data, 'invitations'))
}

// POST /v1/invitations/{id}/accept — принять (адресат или admin). Тела нет. Ответ: data.invitation.
export function acceptInvitation(id) {
  return request(`/invitations/${id}/accept`, { method: 'POST' }).then(data => data.invitation)
}

// POST /v1/invitations/{id}/decline — отклонить (приглашение удаляется). Тела нет.
export function declineInvitation(id) {
  return request(`/invitations/${id}/decline`, { method: 'POST' }).then(data => data.invitation)
}

export function getInvitation(id) {
  return request(`/invitations/${id}`).then(data => data.invitation)
}

export function deleteInvitation(id, options) {
  return request(`/invitations/${id}`, { method: 'DELETE', body: optionalWriteBody(options) }).then(data => data.invitation)
}
