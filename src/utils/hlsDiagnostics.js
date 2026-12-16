// Never expose a playlist, segment URL, API message or raw header to diagnostics.
// A probe observes a *second* request. It cannot prove what the browser blocked.
const KNOWN_TYPES = new Set([
  'application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl',
  'application/json', 'application/problem+json', 'text/html', 'text/plain', 'application/xml',
  'application/octet-stream', 'video/mp4', 'video/mp2t',
])

export function mediaContentType(response) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  return type ? (KNOWN_TYPES.has(type) ? type : 'other') : 'missing'
}

// Also used for fMP4 error envelopes: never call response.json() on a live stream.
export async function readMediaError(response, limit = 8192) {
  const reader = response.body?.getReader()
  const bytes = new Uint8Array(limit)
  let size = 0
  if (reader) {
    try {
      let checkedHeader = false
      while (size < limit) {
        const { done, value } = await reader.read()
        if (done || !value.length) break
        const part = value.subarray(0, limit - size)
        bytes.set(part, size)
        size += part.length
        if (!checkedHeader && size >= 7) {
          checkedHeader = true
          if (new TextDecoder().decode(bytes.subarray(0, 7)) === '#EXTM3U') break
        }
      }
    } finally {
      reader.cancel().catch(() => {})
    }
  }
  const text = new TextDecoder().decode(bytes.subarray(0, size)).trimStart()
  let bodyKind = text ? 'unknown' : 'empty'
  let code
  if (/^#EXTM3U(?:\s|$)/.test(text)) bodyKind = 'playlist'
  else if (/^<(?:!doctype\s+html|html|head|body)\b/i.test(text)) bodyKind = 'html'
  else if (text.startsWith('{') || text.startsWith('[')) {
    bodyKind = 'json'
    try {
      const parsed = JSON.parse(text)
      if (/^\d{1,6}$/.test(String(parsed?.code))) code = String(parsed.code)
    } catch { /* Partial or malformed JSON. */ }
  }
  return { bodyKind, bytes: size, code }
}

export function mediaTransportFailure({ status, reason, contentType, bodyKind }) {
  if (!status) return reason === 'unreadable' || reason === 'timeout'
  return [502, 503, 504].includes(status) && !contentType?.includes('json') && bodyKind !== 'json'
}

export async function diagnoseNativeHls(playlistUrl, signal, inspectBody) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) return null
  signal.addEventListener('abort', abort)
  const timer = setTimeout(abort, 3000)
  const result = {}
  try {
    const response = await fetch(playlistUrl, {
      signal: controller.signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    result.status = response.status
    result.contentType = mediaContentType(response)
    // Public shares need an authoritative HTTP 403, not a guess based on video.error.
    if ((inspectBody || [502, 503, 504].includes(response.status)) && response.status !== 403) {
      Object.assign(result, await readMediaError(response))
    }
  } catch {
    result.reason = controller.signal.aborted ? 'timeout' : 'unreadable'
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    abort()
  }
  return signal.aborted ? null : result
}
