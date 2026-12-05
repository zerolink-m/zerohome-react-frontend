import { useEffect, useRef, useState } from 'react'
import Button from './Button'
import { ORDER_LIMIT } from '../utils/tileOrder'
import './TileOrderPanel.css'

export default function TileOrderPanel({ items, blocked, onMove }) {
  const listRef = useRef(null)
  const drag = useRef(null)
  const [active, setActive] = useState(null)
  const count = Math.min(items.length, ORDER_LIMIT)

  function stop(pointerId, commit) {
    const current = drag.current
    if (!current || current.pointerId !== pointerId) return
    drag.current = null
    cancelAnimationFrame(current.frame)
    setActive(null)
    if (commit && !blocked && current.to !== current.from) onMove(current.from, current.to)
  }

  function indexAt(x, y) {
    const row = document.elementFromPoint(x, y)?.closest('[data-order-index]')
    return row && listRef.current?.contains(row) ? Math.min(Number(row.dataset.orderIndex), count - 1) : null
  }

  useEffect(() => () => {
    if (drag.current) cancelAnimationFrame(drag.current.frame)
    drag.current = null
  }, [])

  function track(current) {
    if (drag.current !== current) return
    const bounds = listRef.current?.getBoundingClientRect()
    if (bounds && current.x >= bounds.left - 24 && current.x <= bounds.right + 24) {
      const edge = 56
      const step = current.y < edge ? -10 : current.y > window.innerHeight - edge ? 10 : 0
      if (step) window.scrollBy(0, step)
      const to = indexAt(current.x, current.y)
      if (to != null && to !== current.to) {
        current.to = to
        setActive({ from: current.from, to })
      }
    }
    current.frame = requestAnimationFrame(() => track(current))
  }

  function start(event, index) {
    if (blocked || drag.current || !event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: index, to: index }
    drag.current = current
    setActive({ from: index, to: index })
    current.frame = requestAnimationFrame(() => track(current))
  }

  return (
    <ol className="tile-order-list" ref={listRef}>
      {items.map(({ key, label, detail }, index) => (
        <li key={key} className="tile-order-row" data-order-index={index}
          data-drop-target={active?.to === index && active.from !== index ? 'true' : undefined}
          data-dragging={active?.from === index ? 'true' : undefined}>
          {index < count && count > 1 ? <span className="tile-order-handle" aria-hidden="true"
            onPointerDown={event => start(event, index)}
            onPointerMove={event => {
              if (drag.current?.pointerId === event.pointerId) Object.assign(drag.current, { x: event.clientX, y: event.clientY })
            }}
            onPointerUp={event => {
              const to = indexAt(event.clientX, event.clientY)
              if (drag.current?.pointerId === event.pointerId && to != null) drag.current.to = to
              stop(event.pointerId, to != null)
            }}
            onPointerCancel={event => stop(event.pointerId, false)}
            onLostPointerCapture={event => stop(event.pointerId, false)}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
              {[4, 9, 14].flatMap(y => [6, 12].map(x => <circle key={`${x}:${y}`} cx={x} cy={y} r="1.5" />))}
            </svg>
          </span> : <span className="tile-order-handle tile-order-spacer" aria-hidden="true" />}
          <span className="tile-order-label"><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
          {index < count && count > 1 && <div className="tile-order-actions" role="group" aria-label={`Переместить: ${label}`}>
            <Button small aria-label={`Выше: ${label}`} aria-disabled={blocked || index === 0}
              onClick={() => { if (!blocked && index > 0) onMove(index, index - 1) }}>↑</Button>
            <Button small aria-label={`Ниже: ${label}`} aria-disabled={blocked || index === count - 1}
              onClick={() => { if (!blocked && index < count - 1) onMove(index, index + 1) }}>↓</Button>
          </div>}
        </li>
      ))}
    </ol>
  )
}
