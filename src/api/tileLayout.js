import { request, wrapBody } from './client'

export const getTileLayout = () => request('/tile-layout').then(data => data.tile_layout)

export function putTileLayout(area, tiles) {
  return request(`/tile-layout/${area}`, { method: 'PUT', body: wrapBody('tile_layout', { tiles }) })
    .then(data => data.tile_layout.tiles)
}
