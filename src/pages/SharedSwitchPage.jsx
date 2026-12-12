import { useLocation, useParams, useSearchParams } from 'react-router'
import StateToggle from '../components/switches/StateToggle'
import OpenSwitchButton from '../components/switches/OpenSwitchButton'
import DashCard from '../components/DashCard'
import SharedPageLayout from './SharedPageLayout'

export default function SharedSwitchPage() {
  const { switchId } = useParams()
  const { key: navigationKey } = useLocation()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')
  // Presentation hint only. The API checks the token and the real device type.
  const openOnly = searchParams.get('control') === 'open'

  if (!token) return <SharedPageLayout />

  return (
    <SharedPageLayout maxWidth={420}>
      <h1 style={{ fontSize: 20, textAlign: 'center', overflowWrap: 'anywhere' }}>
        {openOnly ? 'СКУД' : 'Выключатель'} #{switchId}
      </h1>
      <DashCard key={navigationKey} style={{ textAlign: 'center' }}>
        <div
          style={{
            fontSize: 11,
            color: 'var(--muted-text)',
            marginBottom: 16,
            textTransform: 'uppercase',
            letterSpacing: '0.1em',
          }}
        >
          {openOnly ? 'Управление доступом' : 'Состояние устройства'}
        </div>
        {openOnly ? <OpenSwitchButton switchItem={{ id: switchId, enabled: true }} shareToken={token} />
          : <StateToggle switchId={switchId} authToken={token} />}
      </DashCard>
    </SharedPageLayout>
  )
}
