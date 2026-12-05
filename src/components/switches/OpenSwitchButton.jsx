import { useState } from 'react'
import { useSwitchControl } from '../../hooks/useSwitchControl'
import { ApiError } from '../../api/client'
import { CODES } from '../../api/codes'
import { describeDeviceError } from '../../utils/deviceAccess'
import { useToast } from '../../context/ToastContext'
import Button from '../Button'
import ConfirmDialog from '../ConfirmDialog'

// The API returns this protocol in both full and restricted switch data.
export const SKUD_PROTOCOL = 'ufanet-smart-home'

const UNKNOWN_RESULT = 'Не удалось подтвердить открытие СКУД. Проверьте, открылось ли устройство, прежде чем повторять команду.'

export default function OpenSwitchButton({ switchItem, fullWidth = false, shareToken }) {
  const toast = useToast()
  const [confirmationKey, setConfirmationKey] = useState(null)
  const { id, enabled } = switchItem
  const { key, loading, sending, open, isCurrent } = useSwitchControl(id, shareToken)
  const busy = loading || sending
  const confirming = confirmationKey === key
  const deviceName = switchItem.name || `#${id}`
  const label = enabled ? 'Открыть' : 'Открытие недоступно'

  async function handleOpen() {
    if (!confirming || busy) return
    if (!enabled) {
      setConfirmationKey(null)
      return
    }

    const outcome = await open()
    if (!outcome || !isCurrent()) return
    setConfirmationKey(null)
    const { error, result } = outcome
    if (result?.success === true) {
      toast.success(`Открытие подтверждено: ${deviceName}`)
    } else if (!(error instanceof ApiError) || error.code === CODES.SERVER_ERROR || error.code === CODES.INTERNAL_SERVER_ERROR) {
      toast.error(UNKNOWN_RESULT)
    } else {
      toast.error(describeDeviceError(error, 'Открытие недоступно: устройство не найдено или доступ закрыт.'))
    }
  }

  return (
    <>
      <Button
        variant="accent"
        className={fullWidth ? 'card-action' : undefined}
        style={{ minHeight: 44, width: fullWidth ? '100%' : undefined }}
        aria-label={`${label}: ${deviceName}`}
        aria-haspopup="dialog"
        disabled={!enabled}
        loading={busy}
        onClick={() => setConfirmationKey(key)}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={confirming}
        title="Открыть СКУД?"
        message={`Команда открытия будет отправлена устройству «${deviceName}».`}
        confirmLabel="Открыть"
        onConfirm={handleOpen}
        onCancel={() => setConfirmationKey(null)}
        loading={busy}
      />
    </>
  )
}
