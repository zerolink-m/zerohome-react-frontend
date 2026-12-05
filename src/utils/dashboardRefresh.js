import { useSyncExternalStore } from 'react'
import { clearDeviceListSnapshots } from '../api/snapshots'

export function refreshDeviceAccess(uid) {
  clearDeviceListSnapshots(uid)
  refreshDashboard()
}

// Счётчик обновления главного экрана (список камер/выключателей/соединений).
// Клик по логотипу или изменение доступа обновляет данные без сброса фильтров и страниц.
let refreshKey = 0
const listeners = new Set()

export function refreshDashboard() {
  refreshKey += 1
  for (const fn of listeners) fn()
}

function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useDashboardRefreshKey() {
  return useSyncExternalStore(subscribe, () => refreshKey, () => refreshKey)
}
