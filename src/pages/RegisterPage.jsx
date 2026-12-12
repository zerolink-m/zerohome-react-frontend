import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router'
import { useAuth } from '../context/AuthContext'
import GlassCard from '../components/GlassCard'
import InputField from '../components/InputField'
import Button from '../components/Button'
import Divider from '../components/Divider'
import LogoFull from '../components/LogoFull'
import T from '../styles/tokens'

const EMPTY = { name: '', surname: '', email: '', password: '' }

export default function RegisterPage() {
  const { register } = useAuth()
  const navigate = useNavigate()
  const setAuthenticating = useOutletContext()

  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const errorRef = useRef(null)

  useEffect(() => {
    if (error && !loading) errorRef.current?.focus()
  }, [error, loading])

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (loading) return
    setError('')
    setLoading(true)
    setAuthenticating?.(true)
    try {
      await register(form)
      navigate('/setup', { replace: true, state: { afterLogin: true, returnTo: '/' } })
    } catch (e) {
      setError(e?.message || 'Не удалось зарегистрироваться. Попробуйте ещё раз.')
    } finally {
      setLoading(false)
      setAuthenticating?.(false)
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        zIndex: 1,
        padding: 24,
      }}
    >
      <GlassCard>
        <h1 className="sr-only">Регистрация</h1>
        <div style={{ textAlign: 'center', marginBottom: 32, color: 'var(--accent)', overflow: 'hidden' }}>
          <LogoFull height={40} style={{ maxWidth: '100%', height: 'auto' }} />
        </div>
        <form onSubmit={handleSubmit}>
          {error && <div ref={errorRef} tabIndex={-1} role="alert" style={{ ...T.errorBox, marginBottom: 20 }}>{error}</div>}
          <InputField label="Имя" value={form.name} onChange={(e) => update('name', e.target.value)} required />
          <InputField label="Фамилия" value={form.surname} onChange={(e) => update('surname', e.target.value)} required />
          <InputField
            label="Email"
            type="email"
            value={form.email}
            onChange={(e) => update('email', e.target.value)}
            autoComplete="email"
            required
          />
          <InputField
            label="Пароль"
            type="password"
            value={form.password}
            onChange={(e) => update('password', e.target.value)}
            autoComplete="new-password"
            required
          />
          <Button variant="accent" type="submit" loading={loading} style={{ width: '100%' }}>
            Зарегистрироваться
          </Button>
        </form>
        <Divider />
        <div style={{ textAlign: 'center', fontSize: '0.75rem', color: 'var(--muted-text)' }}>
          Уже есть аккаунт? <Link to="/login" className="text-link">Войти</Link>
        </div>
      </GlassCard>
    </div>
  )
}
