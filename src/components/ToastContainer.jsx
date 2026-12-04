import { useEffect, useState } from 'react'
import { useToast } from '../context/ToastContext'
import { colors } from '../styles/tokens'

const VARIANT_MAP = { error: 'red', success: 'green', warning: 'yellow', info: 'blue' }

function ToastItem({ toast, onClose }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const raf = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(raf)
  }, [])

  const scheme = colors.statuses[VARIANT_MAP[toast.type] || 'default']

  return (
    <div
      className="app-toast"
      style={{
        border: `1px solid ${scheme.border}`,
        color: scheme.text,
        borderRadius: 14,
        boxShadow: 'var(--toast-shadow)',
        maxWidth: 340,
        padding: '12px 16px',
        fontSize: 12,
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateY(0)' : 'translateY(12px)',
      }}
    >
      <span>{toast.message}</span>
      <button type="button" className="toast-close" aria-label="Закрыть уведомление" onClick={onClose}>×</button>
    </div>
  )
}

export default function ToastContainer() {
  const { toasts, announcement, remove } = useToast()

  return (
    <div
      style={{
        position: 'fixed',
        bottom: 16,
        right: 16,
        maxWidth: 'calc(100% - 32px)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        zIndex: 100,
      }}
    >
      <div className="sr-only" role="alert">
        {announcement?.type === 'error' && <span key={announcement.id}>{announcement.message}</span>}
      </div>
      <div className="sr-only" role="status">
        {announcement && announcement.type !== 'error' && <span key={announcement.id}>{announcement.message}</span>}
      </div>
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onClose={() => remove(t.id)} />
      ))}
    </div>
  )
}
