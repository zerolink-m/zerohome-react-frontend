import { useEffect, useState } from 'react'
import { getSwitchState, setSwitchState } from '../../api/switches'
import { ApiError } from '../../api/client'
import { CODES } from '../../api/codes'
import { describeDeviceError, isDeviceAccessDenied } from '../../utils/deviceAccess'
import { useToast } from '../../context/ToastContext'
import Button from '../Button'
import Toggle from '../Toggle'
import { colors } from '../../styles/tokens'
import Spinner from '../Spinner'

const STATE_DENIED = 'Выключатель не найден или управление им недоступно для вашего аккаунта.'

export default function StateToggle({ switchId, authToken, large = false }) {
  const toast = useToast()
  const [state, setState] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const opts = authToken ? { shareToken: authToken } : undefined

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setState(null)
      setLoadError(null)
      try {
        const data = await getSwitchState(switchId, opts)
        if (!cancelled) setState(data.state)
      } catch (e) {
        if (!cancelled) setLoadError(describeDeviceError(e, STATE_DENIED))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchId, authToken, attempt])

  async function handleChange(next) {
    if (sending || state == null) return
    setSending(true)
    try {
      const data = await setSwitchState(switchId, next ? 1 : 0, opts)
      setState(data.state)
    } catch (e) {
      if (isDeviceAccessDenied(e)) {
        setState(null)
        setLoadError(STATE_DENIED)
      } else if (e instanceof ApiError && e.code === CODES.SERVER_ERROR) {
        toast.error('Устройство не отвечает')
      } else {
        toast.error(describeDeviceError(e, STATE_DENIED))
      }
    } finally {
      setSending(false)
    }
  }

  if (loading) {
    return <Spinner inline label="Загрузка состояния…" />
  }

  if (loadError || state == null) return (
    <div>
      <p role="alert" style={{ fontSize: 13, marginBottom: 12 }}>{loadError || 'Состояние устройства неизвестно.'}</p>
      <Button style={{ minHeight: 44 }} onClick={() => setAttempt((value) => value + 1)}>Обновить состояние</Button>
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
      <Toggle aria-label="Состояние выключателя" checked={!!state} onChange={handleChange} disabled={sending} large={large} />
      {sending && <div style={{ fontSize: 11, color: colors.white[3] }}>Отправка команды...</div>}
    </div>
  )
}
