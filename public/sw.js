/* eslint-disable no-restricted-globals */
const CACHE_NAME = 'zc-assets-v3'
const LEGACY_PREFIX = 'zc-shell-v2-'
const ASSET_TYPES = {
  script: /\.(?:js|mjs|cjs)$/i,
  style: /\.css$/i,
  image: /\.(?:apng|avif|bmp|gif|heic|heif|ico|jfif|jpe?g|jxl|png|svgz?|tiff?|webp)$/i,
  video: /\.(?:3g2|3gp|avi|f4v|flv|m4v|mkv|mov|mp4|mpe?g|mpg|mts|ogv|ts|webm|wmv)$/i,
  font: /\.(?:eot|otf|ttc|ttf|woff2?)$/i,
}

const CONTENT_TYPES = {
  script: /^(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i,
  style: /^text\/css\b/i,
  image: /^image\//i,
  video: /^video\//i,
  font: /^(?:font\/|application\/(?:font-|x-font-|vnd\.ms-fontobject))/i,
}

function assetType(request, url) {
  if (request.mode === 'navigate' ||
      request.headers.has('Authorization') || request.headers.has('Range') ||
      /(?:^|\/)(?:api|cursedapi|v1|share)(?:\/|$)/i.test(url.pathname) ||
      [...url.searchParams.keys()].some(key => /token|signature|^sig$|^key$|^auth$/i.test(key))) return null

  if (Object.prototype.hasOwnProperty.call(ASSET_TYPES, request.destination)) return request.destination
  if (request.destination === 'worker' || request.destination === 'sharedworker') return 'script'
  if (request.destination) return null
  return Object.keys(ASSET_TYPES).find(type => ASSET_TYPES[type].test(url.pathname)) ?? null
}

function cacheable(response, type) {
  return response.status === 200 && !response.redirected &&
    CONTENT_TYPES[type].test(response.headers.get('Content-Type') ?? '') &&
    !/\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') ?? '')
}

async function fetchAsset(request, type, immutable) {
  const cache = await caches.open(CACHE_NAME).catch(() => null)
  if (immutable && cache) {
    const cached = await cache.match(request).catch(() => null)
    if (cached) return cached
  }

  let response
  try {
    response = immutable ? await fetch(request) : await fetch(request, { cache: 'no-cache' })
  } catch (error) {
    const cached = await cache?.match(request).catch(() => null)
    if (cached) return cached
    throw error
  }

  if (cache && cacheable(response, type)) {
    await cache.put(request, response.clone()).catch(() => {})
  } else if (cache && !immutable) {
    await cache.delete(request).catch(() => {})
  }
  return response
}

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith(LEGACY_PREFIX)).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    // Do not cache authenticated HTML, share URLs or API responses. If the shell
    // itself is unreachable, keep the route and try again when the browser returns.
    if (request.destination === 'document' && request.headers.get('Accept')?.includes('text/html') &&
        /^\/(?:$|(?:login|register|setup|cams|switches|connections|bulk|account|admin)(?:\/|$))/.test(url.pathname)) {
      event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(`<!doctype html>
        <html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Нет соединения · ZeroHome</title>
        <style>body{font:16px system-ui;margin:12vh auto;padding:16px;max-width:32rem;color-scheme:light dark}button{font:inherit;padding:10px 16px}</style>
        <h1>Нет соединения</h1><p>Не удалось открыть страницу. Проверьте подключение к сети.</p>
        <button onclick="location.reload()">Повторить</button>
        <script>window.addEventListener('online',()=>location.reload(),{once:true})</script></html>`, {
        status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      })))
    }
    return
  }

  const type = assetType(request, url)
  if (!type) return
  const immutable = (type === 'script' || type === 'style') &&
    /^\/assets\/[^/]+-[\w-]{8}\.(?:m?js|css)$/.test(url.pathname)
  event.respondWith(fetchAsset(request, type, immutable))
})
