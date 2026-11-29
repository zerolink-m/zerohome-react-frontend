import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { createConnection } from '../api/connections'
import { describeApiError } from '../api/client'
import { useToast } from '../context/ToastContext'
import DashCard from '../components/DashCard'
import InputField from '../components/InputField'
import SelectField from '../components/SelectField'
import Button from '../components/Button'
import Toggle from '../components/Toggle'
import ConnectionCredentials, {
  CONNECTION_PROVIDERS,
  TUYA_PROVIDER,
  connectionCredentialsFromMeta,
  connectionCredentialsToMeta,
} from '../components/connections/ConnectionCredentials'
import { colors } from '../styles/tokens'

export default function ConnectionCreatePage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const initialProvider = CONNECTION_PROVIDERS.find(({ value }) => value === params.get('proto'))?.value ?? TUYA_PROVIDER
  const [name, setName] = useState('')
  const [enabled, setEnabled] = useState(1)
  const [provider, setProvider] = useState(initialProvider)
  const [credentials, setCredentials] = useState(() => connectionCredentialsFromMeta(initialProvider))
  const [saving, setSaving] = useState(false)
  const namePlaceholder = CONNECTION_PROVIDERS.find(({ value }) => value === provider)?.namePlaceholder

  function handleProviderChange(e) {
    const nextProvider = e.target.value
    setProvider(nextProvider)
    setCredentials(connectionCredentialsFromMeta(nextProvider))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    try {
      const conn = await createConnection({
        provider,
        name,
        enabled: Number(enabled),
        meta: connectionCredentialsToMeta(provider, credentials),
      })
      toast.success('Соединение создано')
      navigate(`/connections/${conn.id}`)
    } catch (err) {
      toast.error(describeApiError(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 560 }}>
      <h1 style={{ fontSize: 20, marginBottom: 24 }}>Добавить соединение</h1>
      <DashCard>
        <form onSubmit={handleSubmit}>
          <InputField
            label="Название"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={namePlaceholder}
            maxLength={255}
            required
            disabled={saving}
          />
          <div style={{ marginBottom: 16 }}>
            <span style={{ display: 'block', fontSize: 12, color: colors.white[4], marginBottom: 6 }}>
              Включено
            </span>
            <Toggle
              checked={enabled === 1}
              onChange={(v) => setEnabled(v ? 1 : 0)}
              aria-label="Включено"
              disabled={saving}
            />
          </div>
          <SelectField
            label="Провайдер"
            value={provider}
            onChange={handleProviderChange}
            options={CONNECTION_PROVIDERS}
            disabled={saving}
          />
          <ConnectionCredentials
            key={provider}
            provider={provider}
            value={credentials}
            onChange={setCredentials}
            disabled={saving}
          />
          <Button variant="accent" type="submit" loading={saving} style={{ width: '100%' }}>
            Создать
          </Button>
        </form>
      </DashCard>
    </div>
  )
}
