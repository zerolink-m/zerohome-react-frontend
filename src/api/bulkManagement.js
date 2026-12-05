import * as cams from './cams'
import * as switches from './switches'
import * as connections from './connections'
import * as users from './users'
import * as sessions from './sessions'
import * as invitations from './invitations'
import * as shares from './shares'

export const BULK_LIMIT = 100
const own = (owner, { uid, role }) => role === 'admin' || (uid != null && String(owner) === String(uid))
const sameId = (a, b) => String(a) === String(b)

export const bulkResources = {
  cams: {
    label: 'Камеры', list: cams.listCams, get: cams.getCamsBulk, create: cams.createCamsBulk,
    patch: cams.patchCamsBulk, remove: cams.deleteCamsBulk,
    canWrite: (row, auth) => own(row.owner, auth) && !cams.isUfanetCamera(row),
    example: { name: 'Камера', protocol: 'rtsp', address: 'camera.example.test', port: 554, username: 'USER', password: 'PASSWORD' },
  },
  switches: {
    label: 'Выключатели', list: switches.listSwitches, get: switches.getSwitchesBulk, create: switches.createSwitchesBulk,
    patch: switches.patchSwitchesBulk, remove: switches.deleteSwitchesBulk,
    canWrite: (row, auth) => own(row.owner, auth) && !['tuya_cloud', 'ufanet-smart-home'].includes(row.control_protocol),
    example: { name: 'Выключатель', control_protocol: 'tuya_local', control_metadata: { device_id: 'ID', local_key: 'KEY', ip: '192.0.2.1', version: '3.3' } },
  },
  connections: {
    label: 'Соединения', limit: 50, list: connections.listConnections, get: connections.getConnectionsBulk, create: connections.createConnectionsBulk,
    patch: connections.patchConnectionsBulk, remove: connections.deleteConnectionsBulk, canWrite: connections.canManageConnection,
    deleteWarning: 'Вместе с соединениями могут быть удалены импортированные устройства.',
    example: { name: 'Ufanet', provider: 'ufanet-smart-home', meta: { contract: 'CONTRACT', password: 'PASSWORD' }, enabled: 1 },
  },
  invitations: {
    label: 'Приглашения', list: invitations.listInvitations, get: invitations.getInvitationsBulk, create: invitations.createInvitationsBulk,
    getOne: invitations.getInvitation, remove: invitations.deleteInvitationsBulk, canWrite: (row, auth) => own(row.invited_by, auth),
    deleteWarning: 'При отзыве доступа к соединению прежние приглашения на его отдельные устройства не восстановятся.',
    example: { device_type: 'cams', device_id: 1, email: 'guest@example.test' },
  },
  shares: {
    wireKey: 'sharings', label: 'Ссылки', list: shares.listShares, get: shares.getSharesBulk, create: shares.createSharesBulk,
    getOne: shares.getShare, remove: shares.deleteSharesBulk, canWrite: (row, auth) => own(row.uid, auth),
    removeLabel: 'Отозвать', example: { device_type: 'cams', device_id: 1, type: 'stream', ttl_seconds: 3600 },
  },
  users: {
    label: 'Пользователи', adminOnly: true, list: users.listUsers, get: users.getUsersBulk, create: users.createUsersBulk,
    patch: users.patchUsersBulk, remove: users.deleteUsersBulk, canWrite: (row, auth) => !sameId(row.id, auth.uid),
    example: { name: 'Имя', surname: 'Фамилия', email: 'user@example.test', password: 'PASSWORD' },
  },
  sessions: {
    label: 'Сессии', adminOnly: true, scoped: true, list: sessions.listSessions, get: sessions.getSessionsBulk,
    remove: sessions.deleteSessionsBulk, removeLabel: 'Завершить',
    canWrite: (row, auth, userId) => !sameId(userId, auth.uid) || (auth.sid != null && !sameId(row.id, auth.sid)),
  },
}

export function parseBulkRows(source, limit = BULK_LIMIT) {
  let rows
  try { rows = JSON.parse(source) } catch { throw new Error('Введите корректный JSON-массив.') }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > limit || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error(`Нужен массив из 1–${limit} объектов.`)
  }
  return rows
}

export function splitBulkResult(result) {
  return Array.isArray(result) ? { succeeded: result, failed: [] } : {
    succeeded: Array.isArray(result?.succeeded) ? result.succeeded : [],
    failed: Array.isArray(result?.failed) ? result.failed : [],
  }
}
