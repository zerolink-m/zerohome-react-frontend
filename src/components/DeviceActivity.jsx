import { formatUnixTs } from '../utils/format'

export default function DeviceActivity({ device, camera = false }) {
  const rows = []
  if (camera && Object.hasOwn(device, 'last_watched')) rows.push(['Последний просмотр', device.last_watched, device.last_watched_by])
  if ((!camera || device.control_protocol) && Object.hasOwn(device, 'last_used')) rows.push([
    camera ? 'Последнее управление PTZ' : 'Последнее управление', device.last_used, device.last_used_by,
  ])
  if (!rows.length) return null

  return (
    <dl style={{ display: 'grid', gap: 4, margin: '8px 0 0', fontSize: 13, color: 'var(--muted-text)' }}>
      {rows.map(([label, at, actor]) => (
        <div key={label} style={{ display: 'flex', flexWrap: 'wrap', gap: '0 6px' }}>
          <dt>{label}:</dt>
          <dd style={{ margin: 0 }}>{at == null ? '—' : (
            <><time dateTime={new Date(at * 1000).toISOString()}>{formatUnixTs(at)}</time>{' · '}{actor == null ? 'без аккаунта' : `пользователь #${actor}`}</>
          )}</dd>
        </div>
      ))}
    </dl>
  )
}
