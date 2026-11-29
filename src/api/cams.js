import { request, getBaseUrl, encodeQueryToken, wrapBody, omitNull } from './client'
import { buildQuery, normalizeList, LIMIT_MAX } from './pagination'
import { getAccessToken } from './authStore'
import { bulkResource } from './bulk'

export const { get: getCamsBulk, create: createCamsBulk, patch: patchCamsBulk, delete: deleteCamsBulk } = bulkResource('/cams', 'cams')

export function isUfanetCamera(cam) {
  return cam?.protocol === 'ufanet-smart-home'
}

export function listCams(filter = { limit: LIMIT_MAX }) {
  return request(`/cams${buildQuery(filter)}`).then(data => normalizeList(data, 'cams'))
}

export function getCam(id) {
  return request(`/cams/${id}`).then(data => data.cam)
}

export function createCam(body, options) {
  return request('/cams', { method: 'POST', body: wrapBody('cam', omitNull(body), options) }).then(data => data.cam)
}

export function patchCam(id, body, options) {
  return request(`/cams/${id}`, { method: 'PATCH', body: wrapBody('cam', body, options) }).then(data => data.cam)
}

export function deleteCam(id) {
  return request(`/cams/${id}`, { method: 'DELETE' }).then(data => data.cam)
}

export function getPtz(id, { shareToken } = {}) {
  if (shareToken) {
    const params = new URLSearchParams({ token: encodeQueryToken(shareToken) })
    return request(`/cams/${id}/ptz?${params.toString()}`, { auth: false }).then(data => data.ptz)
  }
  return request(`/cams/${id}/ptz`).then(data => data.ptz)
}

export function setPtz(id, body, { shareToken, ...options } = {}) {
  if (shareToken) {
    const params = new URLSearchParams({ token: encodeQueryToken(shareToken) })
    return request(`/cams/${id}/ptz?${params.toString()}`, { method: 'POST', body: wrapBody('ptz', body, Object.keys(options).length ? options : undefined), auth: false }).then(data => data.ptz)
  }
  return request(`/cams/${id}/ptz`, { method: 'POST', body: wrapBody('ptz', body, Object.keys(options).length ? options : undefined) }).then(data => data.ptz)
}

export function streamUrl(id, token) {
  return mediaUrl(`/cams/${id}/stream`, token)
}

export function streamAuthHeaders() {
  const token = getAccessToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

function recordingConfig(data) {
  const c = data.recording_config || {}
  return {
    record: c.record ?? 0,
    record_type: c.record_type ?? null,
    record_metadata: c.record_metadata ?? null,
  }
}

export function getRecordingSettings(id) {
  return request(`/cams/${id}/recording`).then(recordingConfig)
}

// PATCH /v1/cams/{id}/recording: ответ — data.recording_config = { record, record_type, record_metadata }.
export function patchRecordingSettings(id, body, options) {
  return request(`/cams/${id}/recording`, { method: 'PATCH', body: wrapBody('recording_config', body, options) }).then(recordingConfig)
}

// List-query записей (default 25, max 255) + временной диапазон from/to (Unix UTC).
export function listRecordings(id, { offset, limit, from, to, ...listQuery } = {}) {
  const params = new URLSearchParams(buildQuery({ offset, limit, ...listQuery }).slice(1))
  if (from != null) params.set('from', from)
  if (to != null) params.set('to', to)
  const qs = params.toString()
  return request(`/cams/${id}/recordings${qs ? `?${qs}` : ''}`).then(data => normalizeList(data, 'recordings'))
}

export function getRecording(id, recordingId) {
  return request(`/cams/${id}/recordings/${encodeURIComponent(recordingId)}`).then(data => data.recording)
}

// Native media elements cannot send Authorization headers; these endpoints accept query tokens.
function mediaUrl(path, token, params = new URLSearchParams()) {
  if (token) params.set('token', encodeQueryToken(token))
  const query = params.toString()
  return `${getBaseUrl()}${path}${query ? `?${query}` : ''}`
}

export function recordingFileUrl(id, recordingId) {
  return mediaUrl(`/cams/${id}/recordings/${encodeURIComponent(recordingId)}/file`, getAccessToken())
}

export function recordingFileUrlWithToken(id, recordingId, shareToken) {
  return mediaUrl(`/cams/${id}/recordings/${encodeURIComponent(recordingId)}/file`, shareToken)
}

export function recordingSnapshotUrl(id, recordingId, at, token = getAccessToken()) {
  const params = new URLSearchParams()
  if (at != null) params.set('at', at)
  return mediaUrl(`/cams/${id}/recordings/${encodeURIComponent(recordingId)}/snapshot`, token, params)
}

// Motion detection
export function getMotionStatus(camId) {
  return request(`/cams/${camId}/motion/status`).then(data => data.motion)
}

export function startMotionDetection(camId) {
  return request(`/cams/${camId}/motion/start`, { method: 'POST' }).then(data => data.motion)
}

export function stopMotionDetection(camId) {
  return request(`/cams/${camId}/motion/stop`, { method: 'POST' }).then(data => data.motion)
}

// Snapshot
export function snapshotUrl(camId, token = getAccessToken()) {
  return mediaUrl(`/cams/${camId}/snapshot`, token)
}

// ONVIF settings
export function patchOnvifSettings(camId, body, options) {
  return request(`/cams/${camId}/onvif`, { method: 'PATCH', body: wrapBody('onvif', body, options) }).then(data => data.onvif)
}

// Push settings: PATCH принимает только настройки (серверные id/user_id/device_*/created_at/updated_at
// из GET-ответа отклоняются как неизвестные поля API).
const PUSH_READONLY = ['id', 'user_id', 'device_type', 'device_id', 'created_at', 'updated_at']
export function pushSettingsPatch(settings) {
  const body = { ...settings }
  for (const k of PUSH_READONLY) delete body[k]
  return body
}

// Push settings
export function getPushSettings(camId) {
  return request(`/cams/${camId}/push-settings`).then(data => data.push_settings)
}

export function patchPushSettings(camId, body, options) {
  return request(`/cams/${camId}/push-settings`, { method: 'PATCH', body: wrapBody('push_settings', pushSettingsPatch(body), options) }).then(data => data.push_settings)
}
