export const ORDER_LIMIT = 1000
const prefixes = { cams: 'cam', switches: 'switch', connections: 'connection' }
export const tileKey = (area, id) => `${prefixes[area]}:${id}`

export function orderTiles(items, order, key) {
  if (!order.length) return items
  const byKey = new Map(items.map(item => [key(item), item]))
  const sorted = []
  for (const id of order) {
    if (!byKey.has(id)) continue
    sorted.push(byKey.get(id))
    byKey.delete(id)
  }
  return [...sorted, ...byKey.values()]
}

export function moveTile(items, index, delta) {
  if (index < 0 || index >= items.length || index + delta < 0 || index + delta >= items.length) return items
  const next = [...items]
  const [tile] = next.splice(index, 1)
  next.splice(index + delta, 0, tile)
  return next
}

export function favoriteOrderItems(favorites, devices) {
  const byKey = new Map(devices.map(item => [item.key, item]))
  const items = favorites.flatMap(row => {
    const item = byKey.get(tileKey(row.device_type, row.device_id))
    if (!item) return []
    return [{ ...item, key: row.id, detail: `${row.device_type === 'cams' ? 'Камера' : 'Выключатель'} · ${item.detail}` }]
  })
  return { items, complete: items.length === favorites.length }
}

export async function collectTiles(load, filter, limit, isActive) {
  const byId = new Map()
  let offset = 0
  let total
  do {
    const page = await load({ ...filter, offset, limit })
    if (!isActive()) return []
    total ??= page.total
    for (const item of page.items) byId.set(String(item.id), item)
    if (!page.items.length) break
    offset += page.items.length
  } while (offset < total)
  return [...byId.values()]
}
