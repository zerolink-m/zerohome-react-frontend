import { request, wrapBody } from './client'

export const listFavorites = () => request('/favorites').then(data => data?.favorites ?? [])

export function addFavorite(device_type, device_id) {
  return request('/favorites', { method: 'POST', body: wrapBody('favorite', { device_type, device_id }) })
    .then(data => data.favorite)
}

export const removeFavorite = (id) => request(`/favorites/${id}`, { method: 'DELETE' })

export function saveFavoriteOrder(ids) {
  return request('/favorites/order', { method: 'PUT', body: wrapBody('favorite_order', { ids }) })
    .then(data => data.favorites)
}
