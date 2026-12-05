import { request, wrapBody, optionalWriteBody } from './client'
import { bulkResource } from './bulk'
import { buildQuery, normalizeList, LIMIT_MAX } from './pagination'

const { get: getInvitationsBulk, create: createBulk, delete: deleteInvitationsBulk } = bulkResource('/invitations', 'invitations')
export { getInvitationsBulk, deleteInvitationsBulk }

// На старом API создание можно временно выключить при сборке.
export const connectionInvitationsEnabled = import.meta.env.VITE_CONNECTION_INVITATIONS !== 'false'
export const CONNECTION_INVITATIONS_DISABLED = 'Приглашения на соединения пока недоступны на этом сервере.'

export async function createInvitationsBulk(rows, options) {
  if (!connectionInvitationsEnabled && rows.some((row) => row.device_type === 'connections')) {
    throw new Error(CONNECTION_INVITATIONS_DISABLED)
  }
  return createBulk(rows, options)
}

// POST /v1/invitations — создать приглашение. data.invitation (status = pending).
export async function createInvitation({ device_type, device_id, email }, options) {
  if (device_type === 'connections' && !connectionInvitationsEnabled) throw new Error(CONNECTION_INVITATIONS_DISABLED)
  return request('/invitations', { method: 'POST', body: wrapBody('invitation', { device_type, device_id, email }, options) })
    .then(data => data.invitation)
}

// GET /v1/invitations — список: отправленные + полученные по email (admin — все).
// Условия по device_type/device_id передаются через общий list-query.
export function listInvitations(filter = { limit: LIMIT_MAX }) {
  return request(`/invitations${buildQuery(filter)}`).then(data => normalizeList(data, 'invitations'))
}

export function listPendingInvitations(filter) {
  return request(`/invitations/pending${buildQuery(filter)}`).then(data => normalizeList(data, 'invitations'))
}

// POST /v1/invitations/{id}/accept — принять (адресат или admin). Тела нет. Ответ: data.invitation.
export function acceptInvitation(id) {
  return request(`/invitations/${id}/accept`, { method: 'POST' }).then(data => data?.invitation ?? null)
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
