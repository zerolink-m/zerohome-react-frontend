import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { listCams } from '../api/cams'
import { listSwitches } from '../api/switches'
import { listConnections } from '../api/connections'
import { getTileLayout } from '../api/tileLayout'
import { loadLayoutSnapshot, saveLayoutSnapshot } from '../api/snapshots'
import { describeApiError } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { useFavorites, favoriteKey } from '../hooks/useFavorites'
import { CONNECTION_PROVIDERS } from '../components/connections/ConnectionCredentials'
import CamCard from '../components/cams/CamCard'
import SwitchCard from '../components/switches/SwitchCard'
import ConnectionCard from '../components/connections/ConnectionCard'
import DeviceSection from '../components/DeviceSection'
import FavoritesSection from '../components/FavoritesSection'
import FavoriteActionCard from '../components/FavoriteActionCard'
import PendingInvitations from '../components/PendingInvitations'
import Button from '../components/Button'
import { useRecoveryRetry } from '../hooks/useRecoveryRetry'
import { useDashboardRefreshKey } from '../utils/dashboardRefresh'
import { orderTiles } from '../utils/tileOrder'

const SECTIONS = [
  { type: 'cams', title: 'Камеры', load: listCams, CardComponent: CamCard, cardProp: 'cam',
    createText: '+ Добавить камеру', emptyText: 'Камеры не найдены' },
  { type: 'switches', title: 'Выключатели', load: listSwitches, CardComponent: SwitchCard, cardProp: 'switchItem',
    createText: '+ Добавить выключатель', emptyText: 'Выключатели не найдены',
    addOptions: [{ label: 'Tuya Local', protoKey: 'tuya_local' }, { label: 'Пользовательский HTTP', protoKey: 'custom' }] },
  { type: 'connections', title: 'Соединения', load: listConnections, CardComponent: ConnectionCard, cardProp: 'connection',
    createText: '+ Добавить соединение', emptyText: 'Соединений нет',
    addOptions: CONNECTION_PROVIDERS.map(({ label, value }) => ({ label, protoKey: value })) },
]
const SECTION_IDS = SECTIONS.map(section => section.type)
const EMPTY_ORDER = []

export default function DashboardPage() {
  const { uid } = useAuth()
  const refreshKey = useDashboardRefreshKey()
  return <Dashboard key={uid} uid={uid} refreshKey={refreshKey} />
}

function Dashboard({ uid, refreshKey }) {
  const favorites = useFavorites(uid, refreshKey)
  const [layout, setLayout] = useState(() => loadLayoutSnapshot(uid))
  const [layoutError, setLayoutError] = useState(null)
  const [layoutRevision, reloadLayout] = useState(0)
  useRecoveryRetry(layoutError, () => reloadLayout(value => value + 1))
  const [forceOpen, setForceOpen] = useState(null)
  const scrolledForRef = useRef(null)

  useEffect(() => {
    if (uid == null) return
    let active = true
    getTileLayout().then(data => {
      if (!active) return
      saveLayoutSnapshot(uid, data)
      setLayout(data)
      setLayoutError(null)
    }).catch(error => {
      if (!active) return
      if (error?.httpStatus === 404 || error?.httpStatus === 405) {
        saveLayoutSnapshot(uid, {})
        setLayout(null)
        setLayoutError(null)
      } else setLayoutError(describeApiError(error))
    })
    return () => { active = false }
  }, [uid, layoutRevision, refreshKey])

  const applyHash = useCallback(() => {
    const hash = (window.location.hash || '').replace(/^#/, '')
    if (!SECTION_IDS.includes(hash)) return
    setForceOpen(hash)
    requestAnimationFrame(() => {
      const el = document.getElementById(hash)
      if (el && scrolledForRef.current !== hash) {
        el.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
        scrolledForRef.current = hash
      }
    })
  }, [])

  useEffect(() => {
    applyHash()
    window.addEventListener('hashchange', applyHash)
    return () => window.removeEventListener('hashchange', applyHash)
  }, [applyHash])

  const home = orderTiles(SECTIONS, layout?.home ?? EMPTY_ORDER, section => section.type)

  return (
    <div>
      <div className="dashboard-header">
        <h1 style={{ fontSize: 20, margin: 0 }}>Устройства</h1>
        <Link to="/bulk" className="dashboard-bulk-action">Массовые операции</Link>
      </div>
      <PendingInvitations uid={uid} refreshKey={refreshKey} />
      <FavoritesSection favorites={favorites} />
      {layoutError && <p role="alert">Не удалось загрузить порядок плиток: {layoutError}{' '}
        <Button small onClick={() => reloadLayout(value => value + 1)}>Повторить</Button></p>}
      {home.map(section => {
        const { type } = section
        return (
          <DeviceSection key={type} {...section} sectionId={type} createTo={`/${type}/new`} iconSrc={`/static-a-content/icons/${type}.svg`}
              forceOpen={forceOpen === type}
              order={layout?.[type]} refreshKey={refreshKey}
              renderCard={type !== 'connections' ? (device, card) => (
                <FavoriteActionCard key={device.id} name={device.name || `#${device.id}`}
                  ready={favorites.ready} selected={favorites.byKey.has(favoriteKey(type, device.id))} disabled={favorites.busy}
                  onAction={() => favorites.toggle(type, device)}>{card}</FavoriteActionCard>
              ) : undefined}
              headerAction={type === 'cams' ? <Button small to="/cams/multi-view" className="multi-view-open">Multi-View</Button> : undefined} />
        )
      })}
    </div>
  )
}
