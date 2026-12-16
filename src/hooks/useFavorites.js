import { useEffect, useMemo, useRef, useState } from 'react'
import { addFavorite, listFavorites, removeFavorite } from '../api/favorites'
import { getCamsBulk } from '../api/cams'
import { getSwitchesBulk } from '../api/switches'
import { describeApiError } from '../api/client'
import { loadListSnapshot, saveListSnapshot } from '../api/snapshots'
import { useRecoveryRetry } from './useRecoveryRetry'
import { useToast } from '../context/ToastContext'

export const favoriteKey = (type, id) => `${type}:${id}`
const resourceKey = ({ device_type, device_id }) => favoriteKey(device_type, device_id)
const readBulk = { cams: getCamsBulk, switches: getSwitchesBulk }

async function hydrateBatch(load, ids) {
  try { return await load(ids) } catch (error) {
    if (error?.code !== '215' && error?.httpStatus !== 404) throw error
    if (ids.length === 1) return []
    const middle = Math.floor(ids.length / 2)
    return [...await hydrateBatch(load, ids.slice(0, middle)), ...await hydrateBatch(load, ids.slice(middle))]
  }
}

export function useFavorites(uid, refreshKey) {
  const toast = useToast()
  const [snapshot, setSnapshot] = useState(null)
  const preview = useMemo(() => loadListSnapshot(uid, 'favorites')?.items ?? [], [uid, refreshKey])
  const [revision, retry] = useState(0)
  const [busy, setBusy] = useState(false)
  const writeInFlight = useRef(false)

  useEffect(() => {
    if (uid == null) return
    let active = true
    async function load() {
      try {
        const rows = await listFavorites()
        const devices = new Map()
        let error = null
        for (const [type, loadGroup] of Object.entries(readBulk)) {
          const ids = [...new Set(rows.filter(row => row.device_type === type).map(row => row.device_id))]
          for (let offset = 0; active && offset < ids.length; offset += 50) {
            try {
              const groupIds = ids.slice(offset, offset + 50)
              const allowed = new Set(groupIds.map(String))
              for (const device of await hydrateBatch(loadGroup, groupIds)) {
                if (allowed.has(String(device.id))) devices.set(favoriteKey(type, device.id), device)
              }
            } catch (failure) { error ??= describeApiError(failure) }
          }
        }
        if (active) setSnapshot({ uid, refreshKey, rows, devices, error })
      } catch (error) {
        if (!active) return
        const unsupported = error?.httpStatus === 404 || error?.httpStatus === 405
        if (unsupported) saveListSnapshot(uid, 'favorites', null, { items: [], total: 0 })
        setSnapshot({ uid, refreshKey, rows: null, unsupported, error: unsupported ? null : describeApiError(error) })
      }
    }
    load()
    return () => { active = false }
  }, [uid, revision, refreshKey])

  const current = snapshot?.uid === uid && snapshot?.refreshKey === refreshKey ? snapshot : null
  useRecoveryRetry(current?.error && !busy, reload)
  const rows = current?.rows
  const visible = useMemo(() => {
    if (!current?.rows) return current?.unsupported ? [] : preview
    return current.rows.flatMap(row => {
      const device = current.devices.get(resourceKey(row))
      return device ? [{ row, device }] : []
    })
  }, [current, preview])
  const byKey = new Map(rows?.map(row => [resourceKey(row), row]))

  useEffect(() => {
    if (rows) saveListSnapshot(uid, 'favorites', null, { items: visible, total: visible.length })
  }, [uid, rows, visible])

  async function mutate(action) {
    if (!rows || writeInFlight.current) return
    writeInFlight.current = true
    setBusy(true)
    try { return await action() } catch (error) {
      toast.error(describeApiError(error))
      if (error?.httpStatus === 404 || error?.httpStatus === 403 || error?.code === '215') reload()
    } finally {
      setBusy(false)
      writeInFlight.current = false
    }
  }

  function reload() {
    setSnapshot(null)
    retry(value => value + 1)
  }

  function toggle(type, device) {
    const key = favoriteKey(type, device.id)
    const existing = byKey.get(key)
    return mutate(async () => {
      if (existing) {
        await removeFavorite(existing.id)
        setSnapshot(value => value?.uid === uid && value.refreshKey === refreshKey && value.rows
          ? { ...value, rows: value.rows.filter(row => row.id !== existing.id) } : value)
      } else {
        const row = await addFavorite(type, device.id)
        setSnapshot(value => {
          if (value?.uid !== uid || value.refreshKey !== refreshKey || !value.rows) return value
          const devices = new Map(value.devices).set(key, device)
          const updated = [...value.rows.filter(item => item.id !== row.id), row]
          updated.sort((a, b) => a.position - b.position || a.id - b.id)
          return { ...value, rows: updated, devices }
        })
      }
    })
  }

  return { ready: Boolean(rows), busy: busy || !rows, error: current?.error, visible, byKey, toggle, reload }
}
