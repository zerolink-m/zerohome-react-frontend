import { useState } from 'react'
import { useNavigate } from 'react-router'
import { createCam } from '../api/cams'
import { describeApiError } from '../api/client'
import { useToast } from '../context/ToastContext'
import DashCard from '../components/DashCard'
import InputField from '../components/InputField'
import SelectField from '../components/SelectField'
import Toggle from '../components/Toggle'
import Button from '../components/Button'
import T from '../styles/tokens'

const INITIAL = {
  name: '',
  address: '',
  port: '',
  path: '',
  username: '',
  password: '',
  enabled: 1,
  control_protocol: '',
  control_address: '',
  control_port: '',
  control_username: '',
  control_password: '',
}

export default function CamCreatePage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [form, setForm] = useState(INITIAL)
  const [saving, setSaving] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitError, setSubmitError] = useState('')

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }))
    setFieldErrors((errors) => errors[field] ? { ...errors, [field]: undefined } : errors)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    const formElement = e.currentTarget
    const address = form.address.trim()
    const port = Number(form.port)
    const controlPort = Number(form.control_port)
    const errors = {}
    if (!address) errors.address = 'Укажите адрес потока'
    if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = 'Введите целое число от 1 до 65535'
    if (form.control_protocol && form.control_port !== '' && (!Number.isInteger(controlPort) || controlPort < 1 || controlPort > 65535)) {
      errors.control_port = 'Введите целое число от 1 до 65535'
    }
    setFieldErrors(errors)
    setSubmitError('')
    const firstInvalidField = Object.keys(errors)[0]
    if (firstInvalidField) {
      formElement.elements.namedItem(firstInvalidField)?.focus()
      return
    }
    setSaving(true)
    try {
      const body = {
        protocol: 'rtsp',
        name: form.name || null,
        address,
        port,
        path: form.path || null,
        username: form.username,
        password: form.password,
        enabled: Number(form.enabled),
        control_protocol: form.control_protocol || null,
        control_address: form.control_protocol ? form.control_address : null,
        control_port: form.control_protocol && form.control_port !== '' ? controlPort : null,
        control_username: form.control_protocol ? form.control_username : null,
        control_password: form.control_protocol ? form.control_password : null,
      }
      const { id } = await createCam(body)
      toast.success('Камера создана')
      navigate(`/cams/${id}`)
    } catch (error) {
      const fields = error?.details?.fields
      const cameraFields = fields?.data?.nested?.cam?.nested ?? fields?.cam?.nested ?? fields
      const invalidFields = Object.entries(cameraFields ?? {}).filter(([name, problem]) =>
        typeof problem?.error === 'string' && formElement.elements.namedItem(name) instanceof HTMLInputElement)
      setFieldErrors(Object.fromEntries(invalidFields.map(([name, problem]) => [name, problem.error])))
      setSubmitError(describeApiError(error))
      if (invalidFields.length && formElement.isConnected && document.activeElement === document.body) {
        formElement.elements.namedItem(invalidFields[0][0])?.focus()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 520 }}>
      <h1 style={{ fontSize: 20, marginBottom: 24 }}>Добавить камеру</h1>
      <DashCard>
        <form onSubmit={handleSubmit} noValidate>
          <InputField
            label="Название"
            name="name"
            error={fieldErrors.name}
            value={form.name}
            onChange={(e) => update('name', e.target.value)}
            placeholder="Камера у входа"
          />
          <InputField
            label="Адрес потока (RTSP)"
            name="address"
            error={fieldErrors.address}
            required
            value={form.address}
            onChange={(e) => update('address', e.target.value)}
          />
          <InputField
            label="Порт"
            name="port"
            error={fieldErrors.port}
            type="number"
            min={1}
            max={65535}
            required
            value={form.port}
            onChange={(e) => update('port', e.target.value)}
          />
          <InputField
            label="Путь потока"
            name="path"
            error={fieldErrors.path}
            value={form.path}
            onChange={(e) => update('path', e.target.value)}
            placeholder="/stream1"
          />
          <InputField label="Логин" name="username" error={fieldErrors.username} value={form.username} onChange={(e) => update('username', e.target.value)} />
          <InputField
            label="Пароль"
            name="password"
            error={fieldErrors.password}
            value={form.password}
            onChange={(e) => update('password', e.target.value)}
          />
          <div style={{ marginBottom: 12 }}>
            <Toggle
              aria-label="Камера включена"
              checked={form.enabled === 1}
              onChange={(v) => update('enabled', v ? 1 : 0)}
            />
          </div>
          <SelectField
            label="PTZ протокол"
            value={form.control_protocol}
            onChange={(e) => update('control_protocol', e.target.value)}
            options={[
              { value: '', label: 'нет' },
              { value: 'onvif', label: 'onvif' },
            ]}
          />
          {form.control_protocol && (
            <>
              <InputField
                label="ONVIF адрес"
                name="control_address"
                error={fieldErrors.control_address}
                value={form.control_address}
                onChange={(e) => update('control_address', e.target.value)}
              />
              <InputField
                label="ONVIF порт"
                name="control_port"
                error={fieldErrors.control_port}
                type="number"
                min={1}
                max={65535}
                value={form.control_port}
                onChange={(e) => update('control_port', e.target.value)}
              />
              <InputField
                label="ONVIF логин"
                name="control_username"
                error={fieldErrors.control_username}
                value={form.control_username}
                onChange={(e) => update('control_username', e.target.value)}
              />
              <InputField
                label="ONVIF пароль"
                name="control_password"
                error={fieldErrors.control_password}
                value={form.control_password}
                onChange={(e) => update('control_password', e.target.value)}
              />
            </>
          )}
          {submitError && <p role="alert" style={{ ...T.errorBox, marginBottom: 16 }}>{submitError}</p>}
          <Button variant="accent" type="submit" loading={saving} style={{ width: '100%' }}>
            Создать
          </Button>
        </form>
      </DashCard>
    </div>
  )
}
