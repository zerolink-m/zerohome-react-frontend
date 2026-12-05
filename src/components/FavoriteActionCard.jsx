import { useEffect, useRef, useState } from 'react'
import Button from './Button'
import Dialog from './Dialog'
import './FavoriteActionCard.css'

const TOUCH_LAYOUT = '(hover: none) and (pointer: coarse)'
const INTERACTIVE = 'button, input, select, textarea, [role="switch"], [role="button"]'
const dialogButtonStyle = { paddingInline: 8 }

export default function FavoriteActionCard({ children, name, remove = false, selected = false, ready = true, disabled, onAction }) {
  const [open, setOpen] = useState(false)
  const press = useRef(null)
  const clearGuard = useRef(null)
  const available = ready && (!selected || remove)
  const action = remove ? 'Удалить' : 'В избранное'

  function cancelPress() {
    if (!press.current) return
    clearTimeout(press.current.timer)
    press.current = null
  }

  useEffect(() => () => {
    cancelPress()
    clearGuard.current?.()
  }, [])

  useEffect(() => {
    if (!available || disabled) cancelPress()
  }, [available, disabled])

  function showActionsFromPress() {
    clearGuard.current?.()
    // Do not let the press release open the underlying link or dismiss the dialog.
    function cleanup() {
      document.removeEventListener('click', suppressClick, true)
      document.removeEventListener('pointerdown', cleanup, true)
      clearGuard.current = null
    }
    function suppressClick(event) {
      if (!event.detail) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cleanup()
    }
    document.addEventListener('click', suppressClick, true)
    document.addEventListener('pointerdown', cleanup, true)
    clearGuard.current = cleanup
    setOpen(true)
  }

  function start(event) {
    if (!available || disabled || event.pointerType !== 'touch' || !window.matchMedia(TOUCH_LAYOUT).matches) return
    if (!event.isPrimary) { cancelPress(); return }
    if (event.target.closest(INTERACTIVE)) return
    cancelPress()
    press.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      timer: setTimeout(() => { press.current = null; showActionsFromPress() }, 450),
    }
  }

  function move(event) {
    const current = press.current
    if (current?.id === event.pointerId && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 10) cancelPress()
  }

  function finish(event) {
    if (press.current?.id === event.pointerId) cancelPress()
  }

  function perform() {
    setOpen(false)
    onAction()
  }

  return (
    <div className={`device-grid-item${available ? ' favorite-action-card' : ''}`}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onPointerLeave={finish}
      onDragStart={event => {
        if (available && window.matchMedia(TOUCH_LAYOUT).matches) event.preventDefault()
      }}
      onContextMenu={event => {
        if (available && window.matchMedia(TOUCH_LAYOUT).matches && !event.target.closest(INTERACTIVE)) event.preventDefault()
      }}>
      {children}
      {ready && <div className="favorite-desktop-action">
        {available ? <Button small variant={remove ? 'danger' : 'default'} disabled={disabled}
          aria-label={remove ? `Удалить из избранного: ${name}` : `В избранное: ${name}`} onClick={perform}>{action}</Button>
          : <span className="favorite-selected-label">В избранном</span>}
      </div>}
      {available && <div className="favorite-keyboard-action"><Button small disabled={disabled} aria-haspopup="dialog"
        onClick={() => setOpen(true)} aria-label={`Действия: ${name}`}>Действия</Button></div>}
      {open && <Dialog open panelClassName="favorite-action-dialog" title={`Действия: ${name}`} onClose={() => setOpen(false)}>
        <h2 className="favorite-action-title">{remove ? 'Удалить из избранного?' : 'Добавить в избранное?'}</h2>
        <p className="favorite-action-device">{name}</p>
        <div className="favorite-dialog-actions">
          <Button style={dialogButtonStyle} data-dialog-initial-focus onClick={() => setOpen(false)}>Отмена</Button>
          <Button style={dialogButtonStyle} className="favorite-dialog-primary" variant={remove ? 'danger' : 'accent'} disabled={disabled} onClick={perform}>{action}</Button>
        </div>
      </Dialog>}
    </div>
  )
}
