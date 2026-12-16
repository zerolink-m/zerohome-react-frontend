import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

const ToastContext = createContext(null)

let idCounter = 0

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const [announcement, setAnnouncement] = useState(null)
  // Keep synchronous IDs: several rejected promises can settle in one React batch.
  const active = useRef(new Map())

  const remove = useCallback((id) => {
    setToasts((list) => list.filter((t) => t.id !== id))
    setAnnouncement((current) => current?.id === id ? null : current)
    clearTimeout(active.current.get(id)?.timer)
    active.current.delete(id)
  }, [])

  useEffect(() => {
    const entries = active.current
    const recovered = () => {
      for (const [id, entry] of entries) if (entry.network) remove(id)
    }
    window.addEventListener('zc:network-recovered', recovered)
    return () => {
      window.removeEventListener('zc:network-recovered', recovered)
      for (const entry of entries.values()) clearTimeout(entry.timer)
      entries.clear()
    }
  }, [remove])

  const show = useCallback(
    (type, message) => {
      const network = type === 'error' && /Не удалось связаться с сервером|Failed to fetch|NetworkError|Load failed/i.test(message)
      for (const [id, entry] of active.current) {
        if ((network && entry.network) || (entry.type === type && entry.message === message)) return id
      }
      if (active.current.size >= 3) remove(active.current.keys().next().value)
      const id = ++idCounter
      const toast = { id, type, message }
      active.current.set(id, { ...toast, network, timer: setTimeout(() => remove(id), 4000) })
      setToasts((list) => [...list, toast])
      setAnnouncement(toast)
      return id
    },
    [remove]
  )

  const value = {
    toasts,
    announcement,
    show,
    remove,
    error: (msg) => show('error', msg),
    success: (msg) => show('success', msg),
    warning: (msg) => show('warning', msg),
    info: (msg) => show('info', msg),
  }

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>
}

export function useToast() {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast должен использоваться внутри ToastProvider')
  return ctx
}
