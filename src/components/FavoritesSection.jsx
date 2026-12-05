import { useState } from 'react'
import DashCard from './DashCard'
import Button from './Button'
import CamCard from './cams/CamCard'
import SwitchCard from './switches/SwitchCard'
import Pagination from './Pagination'
import FavoriteActionCard from './FavoriteActionCard'
import { DEFAULT_LIMIT } from '../api/pagination'

export default function FavoritesSection({ favorites }) {
  const [page, setPage] = useState({ offset: 0, limit: DEFAULT_LIMIT })
  const { visible, error, reload } = favorites
  const errorMessage = error && <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
    Не удалось загрузить избранное: {error} <Button small onClick={reload}>Повторить</Button>
  </div>
  if (!visible.length) return errorMessage || null
  const offset = Math.min(page.offset, Math.floor((visible.length - 1) / page.limit) * page.limit)

  return (
    <DashCard style={{ marginBottom: 24 }}>
      <h2 style={{ fontSize: '1.125rem', margin: '0 0 16px' }}>Избранное</h2>
      {errorMessage}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, var(--card-size)), 1fr))', gap: 16 }}>
        {visible.slice(offset, offset + page.limit).map(({ row, device }) => (
          <FavoriteActionCard key={row.id} name={device.name || `#${device.id}`} remove disabled={favorites.busy}
            onAction={() => favorites.toggle(row.device_type, device)}>
            {row.device_type === 'cams' ? <CamCard cam={device} /> : <SwitchCard switchItem={device} />}
          </FavoriteActionCard>
        ))}
      </div>
      {visible.length > page.limit && <Pagination offset={offset} limit={page.limit} total={visible.length}
        onChange={patch => setPage(current => ({ ...current, ...patch }))} />}
    </DashCard>
  )
}
