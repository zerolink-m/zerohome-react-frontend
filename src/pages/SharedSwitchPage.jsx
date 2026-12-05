import { useLocation, useParams, useSearchParams } from 'react-router'
import StateToggle from '../components/switches/StateToggle'
import OpenSwitchButton from '../components/switches/OpenSwitchButton'
import DashCard from '../components/DashCard'
import { colors } from '../styles/tokens'

export default function SharedSwitchPage() {
  const { switchId } = useParams()
  const { key: navigationKey } = useLocation()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')
  // Presentation hint only. The API checks the token and the real device type.
  const openOnly = searchParams.get('control') === 'open'

  if (!token) {
    return (
      <div style={centerStyle}>
        <div style={{ fontSize: 13, color: colors.white[4] }}>Ссылка недействительна</div>
      </div>
    )
  }

  return (
    <div style={centerStyle}>
      <div style={{ width: '100%', maxWidth: 420, display: 'grid', gap: 24 }}>
        <h1 style={{ fontSize: 20, textAlign: 'center', wordBreak: 'break-all' }}>
          {openOnly ? 'СКУД' : 'Выключатель'} #{switchId}
        </h1>
        <DashCard key={navigationKey} style={{ textAlign: 'center' }}>
          <div
            style={{
              fontSize: 11,
              color: colors.white[3],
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
      </div>
    </div>
  )
}

const centerStyle = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
  background: '#05070d',
}
