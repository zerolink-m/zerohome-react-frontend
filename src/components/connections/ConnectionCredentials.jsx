import { useId } from 'react'
import { TUYA_ENDPOINTS } from '../../api/connections'
import { colors } from '../../styles/tokens'
import InputField from '../InputField'
import SelectField from '../SelectField'

export const TUYA_PROVIDER = 'tuya_cloud'
export const UFANET_PROVIDER = 'ufanet-smart-home'
export const CONNECTION_PROVIDERS = [
  { value: TUYA_PROVIDER, label: 'Tuya Cloud', namePlaceholder: 'Мой Tuya-аккаунт' },
  { value: UFANET_PROVIDER, label: 'Ufanet Smart Home', namePlaceholder: 'Мой умный дом Уфанет' },
]

// Only identifiers from the response are used to initialize the form.
export function connectionCredentialsFromMeta(provider, meta = {}) {
  if (provider === UFANET_PROVIDER) {
    return { contract: String(meta.contract ?? ''), password: '' }
  }
  if (provider === TUYA_PROVIDER) {
    return {
      access_id: meta.access_id || '',
      access_secret: '',
      endpoint: meta.endpoint || 'eu',
      tuya_uid: meta.tuya_uid ?? '',
    }
  }
  return {}
}

export function connectionCredentialsToMeta(provider, value) {
  if (provider === UFANET_PROVIDER) {
    return { contract: value.contract, password: value.password }
  }
  if (provider === TUYA_PROVIDER) {
    return {
      access_id: value.access_id,
      access_secret: value.access_secret,
      endpoint: value.endpoint,
      ...(value.tuya_uid ? { tuya_uid: value.tuya_uid } : {}),
    }
  }
}

const hintStyle = { fontSize: 11, color: colors.white[3], marginTop: -12, marginBottom: 16 }

export default function ConnectionCredentials({ provider, value, onChange, editing = false, tuyaMetaChanged = false, disabled }) {
  const hintId = useId()
  const uidHintId = useId()
  const update = (key) => (e) => onChange({ ...value, [key]: e.target.value })

  if (provider === UFANET_PROVIDER) {
    return (
      <>
        <InputField
          label="Номер договора"
          value={value.contract}
          onChange={update('contract')}
          autoComplete="section-ufanet username"
          pattern={'.*\\S.*'}
          required
          disabled={disabled}
        />
        <InputField
          label={editing ? 'Новый пароль' : 'Пароль'}
          type="password"
          value={value.password}
          onChange={update('password')}
          autoComplete="section-ufanet new-password"
          aria-describedby={editing ? hintId : undefined}
          pattern={'.*\\S.*'}
          required
          disabled={disabled}
        />
        {editing && (
          <div id={hintId} style={hintStyle}>
            Для обновления учётных данных укажите номер договора и введите пароль.
          </div>
        )}
      </>
    )
  }

  if (provider !== TUYA_PROVIDER) return null

  // Existing connections may store a full hostname instead of a region code.
  const endpointOptions = TUYA_ENDPOINTS.some(({ value: option }) => option === value.endpoint)
    ? TUYA_ENDPOINTS
    : [...TUYA_ENDPOINTS, { value: value.endpoint, label: value.endpoint }]

  return (
    <>
      <InputField
        label="Access ID"
        value={value.access_id}
        onChange={update('access_id')}
        required
        disabled={disabled}
      />
      <InputField
        label="Access secret"
        type="password"
        value={value.access_secret}
        onChange={update('access_secret')}
        autoComplete="section-tuya new-password"
        aria-describedby={editing ? hintId : undefined}
        pattern={'.*\\S.*'}
        required={!editing || tuyaMetaChanged}
        disabled={disabled}
      />
      {editing && (
        <div id={hintId} style={hintStyle}>
          Для изменения учётных данных введите Access secret. Чтобы сохранить текущие данные, оставьте этот раздел без изменений.
        </div>
      )}
      <SelectField
        label="Регион (endpoint)"
        value={value.endpoint}
        onChange={update('endpoint')}
        options={endpointOptions}
        required
        disabled={disabled}
      />
      <InputField
        label={editing ? 'Tuya UID' : 'Tuya UID (опционально)'}
        value={value.tuya_uid}
        onChange={update('tuya_uid')}
        aria-describedby={uidHintId}
        disabled={disabled}
      />
      <div id={uidHintId} style={hintStyle}>
        Без tuya_uid синхронизация не сможет работать.
      </div>
    </>
  )
}
