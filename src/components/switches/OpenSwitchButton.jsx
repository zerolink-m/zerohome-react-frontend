import { useRef, useState } from 'react'
import { openSwitch } from '../../api/switches'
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
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const { id, enabled } = switchItem
  const deviceName = switchItem.name || `#${id}`
  const label = enabled ? 'Открыть' : 'Открытие недоступно'

  async function handleOpen() {
    if (inFlight.current) return
    if (!enabled) {
      setConfirming(false)
      return
    }

    inFlight.current = true
    setSending(true)
    try {
      const result = await openSwitch(id, { shareToken })
      if (result?.success === true) {
        toast.success(`Открытие подтверждено: ${deviceName}`)
      } else {
        toast.error(UNKNOWN_RESULT)
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code === CODES.SERVER_ERROR || error.code === CODES.INTERNAL_SERVER_ERROR) {
        toast.error(UNKNOWN_RESULT)
      } else {
        toast.error(describeDeviceError(error, 'Открытие недоступно: устройство не найдено или доступ закрыт.'))
      }
    } finally {
      inFlight.current = false
      setSending(false)
      setConfirming(false)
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
        onClick={() => setConfirming(true)}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={confirming}
        title="Открыть СКУД?"
        message={`Команда открытия будет отправлена устройству «${deviceName}».`}
        confirmLabel="Открыть"
        onConfirm={handleOpen}
        onCancel={() => setConfirming(false)}
        loading={sending}
      />
    </>
  )
}
