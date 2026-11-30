import { tlog } from './utils/timingsLog'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'

import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/600.css'
import '@fontsource/syne/700.css'
import './styles/global.css'

// Инициализируем перехват консоли до всего остального
import './utils/consoleCapture'

import { AuthProvider } from './context/AuthContext'
import { ToastProvider } from './context/ToastContext'
import { HealthProvider } from './context/HealthContext'
import { ThemeProvider } from './context/ThemeContext'
import App from './App'

tlog('этап', 'main.jsx: модули загружены, вызываем render')
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider>
      <BrowserRouter useTransitions={false}>
        <HealthProvider>
          <ToastProvider>
            <AuthProvider>
              <App />
            </AuthProvider>
          </ToastProvider>
        </HealthProvider>
      </BrowserRouter>
    </ThemeProvider>
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .catch(err => console.warn('SW registration failed', err))
  })
}
