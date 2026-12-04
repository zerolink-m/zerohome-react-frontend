import Pill from './Pill'

export default function PillGroup({ items }) {
  return (
    <div className="pill-group">
      {items.map((item, index) => (
        <Pill key={item.key ?? index} variant={item.variant} style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {item.label}
        </Pill>
      ))}
    </div>
  )
}
