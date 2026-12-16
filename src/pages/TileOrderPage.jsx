import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { listCams } from '../api/cams'
import { flattenSwitches, listSwitches } from '../api/switches'
import { listConnections } from '../api/connections'
import { listFavorites, saveFavoriteOrder } from '../api/favorites'
import { reorderFavoriteSnapshot, saveLayoutSnapshot, saveListSnapshot } from '../api/snapshots'
import { getTileLayout, putTileLayout } from '../api/tileLayout'
import { describeApiError } from '../api/client'
import { LIMIT_MAX } from '../api/pagination'
import { useAuth } from '../context/AuthContext'
import { useRecoveryRetry } from '../hooks/useRecoveryRetry'
import { useToast } from '../context/ToastContext'
import DashCard from '../components/DashCard'
import Button from '../components/Button'
import Spinner from '../components/Spinner'
import TileOrderPanel from '../components/TileOrderPanel'
import { collectTiles, favoriteOrderItems, moveTile, orderTiles, ORDER_LIMIT, tileKey } from '../utils/tileOrder'

const BACK = '/account#appearance'
const LABELS = { home: 'Разделы', cams: 'Камеры', switches: 'Выключатели', connections: 'Соединения', favorites: 'Избранное' }
const CATALOGS = { cams: listCams, switches: listSwitches, connections: listConnections }
const same = (left, right) => left?.length === right?.length && left.every((value, i) => value === right[i])

export default function TileOrderPage() {
  const { uid } = useAuth()
  return <Editor key={uid} uid={uid} />
}

function Editor({ uid }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [area, setArea] = useState('home')
  const [data, setData] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [revision, retry] = useState(0)
  const [error, setError] = useState(null)
  useRecoveryRetry(error && !data, reload)
  const [saveErrors, setSaveErrors] = useState([])
  const [announce, setAnnounce] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (uid == null) return
    let active = true
    async function load() {
      try {
        const [layout, favorites, ...lists] = await Promise.all([
          getTileLayout(), listFavorites(), ...Object.values(CATALOGS).map(fetch => collectTiles(fetch, {}, LIMIT_MAX, () => active)),
        ])
        if (!active) return
        saveLayoutSnapshot(uid, layout)
        Object.keys(CATALOGS).forEach((type, i) => {
          saveListSnapshot(uid, type, { catalog: true }, { items: lists[i], total: lists[i].length })
        })
        const devices = Object.fromEntries(Object.keys(CATALOGS).map((type, i) => [type, (type === 'switches' ? flattenSwitches(lists[i]) : lists[i]).map(item => ({
          key: tileKey(type, item.id), label: item.name || `#${item.id}`, detail: `#${item.id}`,
        }))]))
        const favoriteItems = favoriteOrderItems(favorites, Object.values(devices).flat())
        setData({ layout, devices: { ...devices, home: Object.keys(CATALOGS).map(key => ({ key, label: LABELS[key] })), favorites: favoriteItems.items }, favoritesComplete: favoriteItems.complete })
      } catch (failure) {
        if (active) setError(failure?.httpStatus === 404 ? 'Редактор порядка недоступен на этом сервере.' : describeApiError(failure))
      }
    }
    load()
    return () => { active = false }
  }, [uid, revision])

  const standard = data?.devices[area] ?? []
  const saved = data?.layout[area] ?? []
  const items = orderTiles(standard, drafts[area] ?? saved, item => item.key)
  const incompleteFavorites = area === 'favorites' && data && !data.favoritesComplete
  const dirty = Object.keys(drafts)

  function updateDraft(keys) {
    setDrafts(previous => {
      const next = { ...previous }
      if (same(keys, area === 'favorites' ? standard.map(item => item.key) : saved)) delete next[area]
      else next[area] = keys
      return next
    })
  }

  function move(from, to) {
    if (busy.current || incompleteFavorites) return
    const adjustable = items.slice(0, ORDER_LIMIT)
    const next = moveTile(adjustable, from, to - from)
    if (next === adjustable) return
    const keys = next.map(item => item.key)
    const initial = orderTiles(standard, saved, item => item.key).slice(0, ORDER_LIMIT).map(item => item.key)
    updateDraft(same(initial, keys) && drafts[area]?.length !== 0 ? (area === 'favorites' ? standard.map(item => item.key) : saved) : keys)
    setAnnounce(`${items[from].label}: позиция ${to + 1} из ${items.length}.`)
  }

  async function save() {
    if (busy.current || !dirty.length) return
    busy.current = true
    setSaving(true)
    setSaveErrors([])
    const failures = []
    let completed = 0
    let confirmedLayout = data.layout
    try {
      for (const key of dirty) {
        if (!mounted.current) return
        try {
          if (key === 'favorites') {
            const order = await saveFavoriteOrder(drafts[key])
            if (!mounted.current) return
            reorderFavoriteSnapshot(uid, order)
            setData(previous => {
              const byId = new Map(previous.devices.favorites.map(item => [item.key, item]))
              const favorites = order.flatMap(row => byId.has(row.id) ? [byId.get(row.id)] : [])
              return { ...previous, favoritesComplete: favorites.length === order.length, devices: { ...previous.devices, favorites } }
            })
          } else {
            const tiles = await putTileLayout(key, drafts[key])
            if (!mounted.current) return
            confirmedLayout = { ...confirmedLayout, [key]: tiles }
            saveLayoutSnapshot(uid, confirmedLayout)
            setData(previous => ({ ...previous, layout: { ...previous.layout, [key]: tiles } }))
          }
          setDrafts(previous => { const next = { ...previous }; delete next[key]; return next })
          completed++
        } catch (failure) {
          const changed = failure?.httpStatus === 404 || failure?.code === '269'
          failures.push(`${LABELS[key]}: ${changed ? 'список доступных плиток изменился. Обновите список перед повтором.' : describeApiError(failure)}`)
        }
      }
      if (!mounted.current) return
      if (!failures.length) {
        toast.success('Порядок плиток сохранён')
        navigate(BACK)
      } else {
        setSaveErrors(completed ? ['Часть изменений сохранена.', ...failures] : failures)
      }
    } finally { busy.current = false; setSaving(false) }
  }

  function reload() {
    setData(null)
    setDrafts({})
    setError(null)
    setSaveErrors([])
    retry(value => value + 1)
  }

  return (
    <div className="tile-order-page">
      <h1>Порядок плиток</h1>
      <p style={{ color: 'var(--muted-text)' }}>Потяните плитку за ручку или используйте стрелки. Порядок сохранится в вашем аккаунте только после нажатия «Сохранить».</p>
      {error ? <DashCard><p role="alert">{error}</p><Button onClick={reload}>Повторить</Button></DashCard>
        : !data ? <Spinner label="Загрузка плиток…" /> : <>
          <div className="tile-order-tabs" role="group" aria-label="Что переставить">
            {Object.entries(LABELS).map(([key, label]) => <Button small key={key} aria-pressed={key === area}
              variant={key === area ? 'accent' : 'default'} disabled={saving} onClick={() => { setArea(key); setAnnounce('') }}>{label}</Button>)}
          </div>
          <DashCard>
            <h2 style={{ fontSize: '1.125rem', marginBottom: 12 }}>{LABELS[area]}</h2>
            {incompleteFavorites && <p role="alert">Доступ к части устройств изменился. Обновите список, чтобы не менять их порядок вслепую.</p>}
            {items.length > ORDER_LIMIT && <p>Можно переставить первые {ORDER_LIMIT} плиток.</p>}
            {items.length ? <TileOrderPanel key={area} items={items} blocked={saving || incompleteFavorites} onMove={move} /> : <p>В этом разделе пока нет плиток.</p>}
            {area !== 'favorites' && (drafts[area] ?? saved).length > 0 && <Button small style={{ marginTop: 12, minHeight: 44 }}
              disabled={saving} onClick={() => { updateDraft([]); setAnnounce('Стандартный порядок выбран. Нажмите «Сохранить».') }}>Восстановить стандартный порядок</Button>}
          </DashCard>
        </>}
      <span role="status" className="sr-only">{announce}</span>
      {saveErrors.length > 0 && <div role="alert" style={{ marginTop: 12 }}>
        {saveErrors.map(text => <p key={text}>{text}</p>)}
      </div>}
      <div className="tile-order-footer">
        {(saveErrors.length > 0 || incompleteFavorites) && <Button disabled={saving} onClick={reload}>Загрузить заново без несохранённых правок</Button>}
        <Button onClick={() => navigate(BACK)} disabled={saving}>Отмена</Button>
        <Button variant="accent" onClick={save} loading={saving} disabled={!dirty.length}>Сохранить</Button>
      </div>
    </div>
  )
}
