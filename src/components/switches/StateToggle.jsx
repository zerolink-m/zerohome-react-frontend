import { useEffect } from 'react'
import { useRecoveryRetry } from '../../hooks/useRecoveryRetry'
import { useSwitchControl } from '../../hooks/useSwitchControl'
import { ApiError } from '../../api/client'
import { CODES } from '../../api/codes'
import { describeDeviceError, isDeviceAccessDenied } from '../../utils/deviceAccess'
import { useToast } from '../../context/ToastContext'
import Button from '../Button'
import Toggle from '../Toggle'
import { colors } from '../../styles/tokens'
import { formatUnixTs } from '../../utils/format'
import Spinner from '../Spinner'

const STATE_DENIED = 'Выключатель не найден или управление им недоступно для вашего аккаунта.'

export default function StateToggle({ switchId, authToken, initialData, large = false }) {
  const toast = useToast()
  const { data: stored, readError, hasRead, loading, sending, pendingState, read, writeState, isCurrent } =
    useSwitchControl(switchId, authToken, initialData)
  const state = pendingState ?? stored?.state
  const loadError = readError && describeDeviceError(readError, STATE_DENIED)
  const needsRead = !initialData && !hasRead
  useRecoveryRetry(readError?.httpStatus === 0 && !loading && !sending, () => read(true))

  useEffect(() => {
    if (needsRead && !sending) read()
  }, [needsRead, sending, read])

  async function handleChange(next) {
    if (loading || sending || !stored || loadError) return
    const outcome = await writeState(next ? 1 : 0)
    if (!outcome || !isCurrent()) return
    const { error, result } = outcome
    if (isDeviceAccessDenied(error)) return // Shown in the shared read error UI.
    if (error?.httpStatus === 0 || error?.httpStatus >= 500) {
      toast.warning('Команда не подтверждена. Обновите состояние перед повторной отправкой.')
      return
    }
    if (error instanceof ApiError && error.code === CODES.SERVER_ERROR) {
      toast.error('Устройство не отвечает')
    } else if (error) {
      toast.error(describeDeviceError(error, STATE_DENIED))
    } else if (result?.state !== 0 && result?.state !== 1) {
      toast.error('Не удалось подтвердить состояние устройства.')
    }
  }

  if (loading || (needsRead && !sending)) {
    return <Spinner inline label="Загрузка состояния…" />
  }

  if (loadError || state == null) return (
    <div>
      <p role="alert" style={{ fontSize: 13, marginBottom: 12 }}>{loadError || 'Состояние устройства неизвестно.'}</p>
      <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 8 }}>
        {!loadError && stored && <>
          <Button style={{ minHeight: 44 }} disabled={sending} onClick={() => handleChange(true)}>Включить</Button>
          <Button style={{ minHeight: 44 }} disabled={sending} onClick={() => handleChange(false)}>Выключить</Button>
        </>}
        <Button style={{ minHeight: 44 }} disabled={sending} onClick={() => read(true)}>Обновить состояние</Button>
      </div>
      {sending && <div role="status">Отправка команды…</div>}
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
      <Toggle aria-label="Состояние выключателя" checked={!!state} onChange={handleChange} disabled={sending} large={large} />
      {!sending && stored.state_updated_at != null && <span style={{ fontSize: 12, color: colors.white[4] }}>
        Состояние сохранено: {formatUnixTs(stored.state_updated_at)}
      </span>}
      {sending && <div role="status" style={{ fontSize: 11, color: colors.white[3] }}>Отправка команды…</div>}
    </div>
  )
}
