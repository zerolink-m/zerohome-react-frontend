import { useEffect, useId, useMemo, useState } from 'react'
import { useRecoveryRetry } from '../hooks/useRecoveryRetry'
import { SEARCH_COLUMNS, SEARCH_COLUMN_LABELS, DEFAULT_LIMIT, LIMIT_MAX } from '../api/pagination'
import { collectTiles, orderTiles, tileKey } from '../utils/tileOrder'
import { useAuth } from '../context/AuthContext'
import { loadListSnapshot, saveListSnapshot } from '../api/snapshots'
import { flattenSwitches } from '../api/switches'
import DashCard from './DashCard'
import SearchBar from './SearchBar'
import Pagination from './Pagination'
import AddDevicePlaceholder from './AddDevicePlaceholder'
import MaskIcon from './MaskIcon'
import { colors } from '../styles/tokens'
import { useLoadGate } from '../hooks/useLoadGate'
import PageLoader from './PageLoader'
import Button from './Button'

const EMPTY_ORDER = []

// Переиспользуемая сворачиваемая секция устройства (камеры/выключатели/соединения).
// props:
//   title          — заголовок секции
//   type           — ключ для SEARCH_COLUMNS/SEARCH_COLUMN_LABELS ('cams' | 'switches' | 'connections')
//   load           — функция загрузки (filter) => Promise<{items,total}>
//   CardComponent  — компонент карточки элемента
//   cardProp       — имя пропа, под которым элемент передаётся в карточку ('cam' | 'switchItem' | 'connection')
//   createTo       — маршрут кнопки создания (для плейсхолдера)
//   createText     — подпись плейсхолдера ("+ Добавить …")
//   emptyText      — текст при отсутствии элементов (плейсхолдер всё равно рендерится)
//   iconSrc        — путь к иконке заголовка (справа от <h2>)
//   addOptions     — [{ label, protoKey }]: если задан, плейсхолдер открывает меню
//   defaultOpen    — начально развёрнута (по умолчанию true)
//   sectionId      — id корневого DOM-элемента (для hash-based back-navigation)
//   forceOpen      — если true, секция принудительно разворачивается (для hash-скролла)
//   headerAction   — дополнительный элемент в заголовке (между title и iconSrc)
export default function DeviceSection({
  title,
  type,
  load,
  CardComponent,
  cardProp,
  createTo,
  createText,
  emptyText,
  iconSrc,
  addOptions,
  defaultOpen = true,
  sectionId,
  forceOpen,
  headerAction,
  order = EMPTY_ORDER,
  refreshKey,
  renderCard,
}) {
  const [stale, setStale] = useState(null)
  const { uid } = useAuth()
  const [open, setOpen] = useState(defaultOpen)
  const contentId = useId()
  const [filter, setFilter] = useState({ offset: 0, limit: DEFAULT_LIMIT })
  const [revision, retry] = useState(0)
  const catalogKey = JSON.stringify({ ...filter, offset: 0, limit: LIMIT_MAX, catalog: true })
  const attemptKey = JSON.stringify([catalogKey, revision, refreshKey])
  const [failedCatalog, setFailedCatalog] = useState(null)
  const fallback = order.length > 0 && failedCatalog === attemptKey
  const full = order.length > 0 && !fallback
  const requestKey = full ? catalogKey : JSON.stringify(filter)
  // И обычная страница, и полный список для сохранённого порядка обновляются после превью.
  const [initialSnap] = useState(() => loadListSnapshot(uid, type, JSON.parse(requestKey)))
  const [data, setData] = useState(initialSnap || { items: [], total: 0 })
  const [dataUid, setDataUid] = useState(uid)
  const [dataRequest, setDataRequest] = useState(initialSnap ? requestKey : null)
  const [loading, setLoading] = useState(!initialSnap)
  const [loadError, setLoadError] = useState(null)
  const gate = useLoadGate(loading || dataRequest !== requestKey, loadError)
  useRecoveryRetry(stale || loadError || fallback, () => retry(value => value + 1))

  // Форсированное раскрытие (по hash-навигации из детальных страниц).
  useEffect(() => {
    if (forceOpen) setOpen(true)
  }, [forceOpen])

  useEffect(() => {
    let cancelled = false
    async function run() {
      // Результаты поиска не сохраняем: снимок только для обычных страниц списка.
      const query = JSON.parse(requestKey)
      const snapshottable = !query.search
      const snap = snapshottable ? loadListSnapshot(uid, type, query) : null
      if (snap) {
        setData(snap)
        setDataUid(uid)
        setDataRequest(requestKey)
        setLoading(false)
      } else {
        setLoading(true)
      }
      setStale(null)
      setLoadError(null)
      try {
        const res = full ? { items: await collectTiles(load, query, LIMIT_MAX, () => !cancelled) } : await load(query)
        if (!cancelled) {
          if (!full && query.offset > 0 && query.offset >= res.total) {
            setFilter(current => ({ ...current, offset: Math.floor(Math.max(0, res.total - 1) / current.limit) * current.limit }))
            return
          }
          setData(res)
          setDataUid(uid)
          setDataRequest(requestKey)
          if (snapshottable) saveListSnapshot(uid, type, query, res)
        }
      } catch (e) {
        if (!cancelled) {
          // Сохранённые карточки остаются доступны; ошибка привязана к секции, не к глобальному тосту.
          if (snap) setStale(e.message || 'Не удалось обновить данные.')
          else if (full) setFailedCatalog(attemptKey)
          else setLoadError(e.message)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [requestKey, attemptKey, full, load, type, uid])

  const items = useMemo(() => {
    if (dataUid !== uid) return []
    return type === 'switches' ? flattenSwitches(data.items) : data.items
  }, [data.items, dataUid, type, uid])
  const orderedItems = useMemo(() => orderTiles(items, order, item => tileKey(type, item.id)), [items, order, type])
  const total = full ? orderedItems.length : data.total
  const offset = full ? Math.min(filter.offset, Math.floor(Math.max(0, total - 1) / filter.limit) * filter.limit) : filter.offset
  const visible = full ? orderedItems.slice(offset, offset + filter.limit) : items
  return (
    <DashCard style={{ marginBottom: 24 }} id={sectionId}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="section-toggle"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen((v) => !v)}
          style={{
            background: 'none',
            border: 'none',
            color: 'inherit',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '4px 0',
            fontFamily: 'inherit',
          }}
        >
          <span aria-hidden="true" style={{ fontSize: 13, color: colors.white[4], width: 14, display: 'inline-block' }}>
            {open ? '▾' : '▸'}
          </span>
          <span style={{ fontSize: '1.125rem', fontWeight: 600 }}>{title}</span>
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {headerAction}
          {iconSrc && (
            <MaskIcon src={iconSrc} size={22} color="var(--w70)" className="hide-mobile" />
          )}
        </div>
      </div>

      <div id={contentId} hidden={!open} style={{ marginTop: 20 }}>
      {open && (
        <>
          <SearchBar
            compact
            columns={SEARCH_COLUMNS[type]}
            labels={SEARCH_COLUMN_LABELS[type]}
            appliedFilter={filter}
            onSearch={(patch) => setFilter((f) => ({ ...f, offset: 0, search_method: null, ...patch }))}
          />

          {gate.busy ? (
            <PageLoader gate={gate} compact onRetry={() => retry(value => value + 1)} />
          ) : (
            <>
              {stale && <p role="status" style={{ color: 'var(--muted-text)' }}>
                Показаны сохранённые данные. {stale}{' '}
                <Button small onClick={() => retry(value => value + 1)}>Повторить</Button>
              </p>}
              {items.length === 0 && (
                <div style={{ fontSize: 13, color: 'var(--muted-text)', marginBottom: 12 }}>{emptyText}</div>
              )}
              {fallback && <p role="status" style={{ color: 'var(--muted-text)' }}>Не удалось загрузить весь список. Временно показан стандартный порядок.{' '}<Button small onClick={() => retry(value => value + 1)}>Повторить</Button></p>}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    'repeat(auto-fill, minmax(min(100%, var(--card-size)), 1fr))',
                  gap: 16,
                }}
              >
                {visible.map(item => {
                  const card = <CardComponent {...{ [cardProp]: item }} />
                  return renderCard ? renderCard(item, card) : <div key={item.id} className="device-grid-item">{card}</div>
                })}
                <AddDevicePlaceholder
                  createTo={createTo}
                  createText={createText}
                  addOptions={addOptions}
                />
              </div>
            </>
          )}

          <Pagination
            offset={offset}
            limit={filter.limit}
            total={total}
            onChange={(patch) => setFilter((f) => ({ ...f, ...patch }))}
          />
        </>
      )}
      </div>
    </DashCard>
  )
}
