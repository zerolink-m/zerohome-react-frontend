// Separate from general debugging: these entries also appear in the in-app console.
const enabled = {
  webrtc: import.meta.env.VITE_APP_WEBRTC_ERROR_DEBUG === 'true',
  hls: import.meta.env.VITE_APP_HLS_ERROR_DEBUG === 'true',
  fmp4: import.meta.env.VITE_APP_FMP4_ERROR_DEBUG === 'true',
}

export function streamErrorDebugEnabled(format) {
  return enabled[format] === true
}

// Never stringify an exception, SDP, a URL, a media element or an API response.
const labels = new Set(['stage', 'reason', 'mode', 'nextFormat', 'type', 'details', 'bodyKind',
  'errorName', 'sourceState', 'connectionState', 'iceConnectionState'])
const metrics = new Set(['nodeIndex', 'wsCloseCode', 'framesDecoded', 'framesReceived', 'bytesReceived',
  'staleMs', 'mediaErrorCode', 'delayMs', 'attempt', 'status', 'bytes', 'mediaCode', 'readyState',
  'networkState', 'currentTime', 'bufferedEnd', 'frames', 'droppedFrames', 'stalledMs', 'queueLength', 'pendingBytes'])
const flags = new Set(['hidden', 'online', 'forced', 'fatal', 'updating'])
const label = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)

export function streamErrorDebug(format, event, fields = {}) {
  if (!streamErrorDebugEnabled(format) || !label(event)) return
  const safe = { online: globalThis.navigator?.onLine, hidden: globalThis.document?.hidden }
  for (const [key, value] of Object.entries(fields)) {
    if ((metrics.has(key) && Number.isFinite(value)) || (flags.has(key) && typeof value === 'boolean') ||
        (labels.has(key) && label(value)) ||
        ((key === 'camId' || key === 'code') && ['number', 'string'].includes(typeof value) && /^\d{1,16}$/.test(value)) ||
        (key === 'contentType' && typeof value === 'string' && /^(?:[\w.+-]+\/[\w.+-]+|missing|other)$/.test(value))) {
      safe[key] = value
    }
  }
  console.warn(`[stream:${format}] ${event}`, safe)
}
