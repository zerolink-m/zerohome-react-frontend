import { ApiError, describeApiError } from '../api/client'
import { CODES } from '../api/codes'

// A device returned to a guest is usable, but only its owner or an admin can manage access.
export function canManageDevice(device, uid, role) {
  return device != null && (role === 'admin' || (uid != null && device.owner != null && String(device.owner) === String(uid)))
}

export const supportsSwitchState = (protocol) => ['tuya_cloud', 'tuya_local', 'custom'].includes(protocol)

export function isDeviceAccessDenied(error) {
  // The backend deliberately returns 404 for devices that are no longer visible.
  return error instanceof ApiError && (
    error.httpStatus === 403 || error.httpStatus === 404 || error.code === CODES.NOT_FOUND ||
    error.code === CODES.FORBIDDEN || error.code === CODES.FORBIDDEN_ROLE || error.code === CODES.FORBIDDEN_RESOURCE
  )
}

export function describeDeviceError(error, deniedMessage) {
  return isDeviceAccessDenied(error) ? deniedMessage : describeApiError(error)
}
