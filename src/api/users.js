import { request, wrapBody, optionalWriteBody } from './client'
import { bulkResource } from './bulk'
import { buildQuery, normalizeList } from './pagination'

export const { get: getUsersBulk, create: createUsersBulk, patch: patchUsersBulk, delete: deleteUsersBulk } = bulkResource('/users', 'users')

// GET /v1/users: admin видит всех, обычный пользователь — только себя.
export function listUsers(filter) {
  return request(`/users${buildQuery(filter)}`).then(data => normalizeList(data, 'users'))
}

// Профиль владельца текущего bearer без поиска по email или сохранённого uid.
export function getMe() {
  return request('/users/me').then(data => data.user)
}

export function getUser(id) {
  return request(`/users/${id}`).then(data => data.user)
}

export function createUser(body, options) {
  return request('/users', { method: 'POST', body: wrapBody('user', body, options) }).then(data => data.user)
}

export function patchUser(id, body, options) {
  return request(`/users/${id}`, { method: 'PATCH', body: wrapBody('user', body, options) }).then(data => data.user)
}

export function deleteUser(id, options) {
  return request(`/users/${id}`, { method: 'DELETE', body: optionalWriteBody(options) }).then(data => data.user)
}
