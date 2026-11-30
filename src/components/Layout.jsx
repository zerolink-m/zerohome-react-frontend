import { Outlet } from 'react-router'
import Navbar from './Navbar'
import FooterVersion from './FooterVersion'
import { useBackendHealth } from '../context/HealthContext'
import { useCompactNavbar } from '../hooks/useCompactNavbar'
import { colors } from '../styles/tokens'

const bannerBase = {
  borderRadius: 12,
  padding: '10px 16px',
  fontSize: 12,
  marginBottom: 20,
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  flexWrap: 'wrap',
}

export default function Layout() {
  useCompactNavbar()
  const { online } = useBackendHealth()

  return (
    <div style={{ minHeight: '100vh', position: 'relative', zIndex: 1 }}>
      <Navbar />
      <main className="app-main">
        {online === false && (
          <div
            style={{
              ...bannerBase,
              background: colors.statuses.red.bg,
              border: `1px solid ${colors.statuses.red.border}`,
              color: colors.statuses.red.text,
            }}
          >
            Нет связи с сервером. Повторная попытка автоматически...
          </div>
        )}
        <Outlet />
      </main>
      <FooterVersion />
    </div>
  )
}
