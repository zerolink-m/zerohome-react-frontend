import { request, wrapBody, optionalWriteBody } from './client'

// IDs are a comma-separated path parameter. For PATCH the array is positional:
// item N applies to ID N. Do not sort or deduplicate either array.
export function bulkResource(path, key) {
  const pathFor = (ids) => `${path}/bulk/${(Array.isArray(ids) ? ids : String(ids).split(',')).map(encodeURIComponent).join(',')}`
  const readResult = data => data[key]
  return {
    get: (ids) => request(pathFor(ids)).then(readResult),
    create: (items, options) => request(`${path}/bulk`, { method: 'POST', body: wrapBody(key, items, options) }).then(readResult),
    patch: (ids, items, options) => request(pathFor(ids), { method: 'PATCH', body: wrapBody(key, items, options) }).then(readResult),
    // Return the server's array or { succeeded, failed } as-is.
    delete: (ids, options) => request(pathFor(ids), { method: 'DELETE', body: optionalWriteBody(options) }).then(readResult),
  }
}
