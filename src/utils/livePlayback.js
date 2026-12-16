// A playing event, a growing buffer or a moving audio clock doesn't guarantee video.
export function playbackSample(video, drawnFrames) {
  const quality = video.getVideoPlaybackQuality?.()
  const droppedFrames = quality?.droppedVideoFrames ?? 0
  const frames = drawnFrames ?? (quality ? Math.max(0, quality.totalVideoFrames - droppedFrames) : video.webkitDecodedFrameCount)
  const buffered = video.buffered
  return {
    frames, droppedFrames, currentTime: video.currentTime,
    bufferedEnd: buffered.length ? buffered.end(buffered.length - 1) : 0,
    readyState: video.readyState, networkState: video.networkState, mediaCode: video.error?.code,
  }
}

export function watchLivePlayback(video, { drawnFrames, onProgress, onStall }) {
  let previous = playbackSample(video, drawnFrames?.())
  let lastProgress = performance.now()
  let started = false
  const reset = () => { lastProgress = performance.now() }
  let frameCallback
  let stopped = false
  function progress() {
    reset()
    if (!started) {
      started = true
      onProgress()
    }
  }
  function presented() {
    if (stopped) return
    progress()
    if (!stopped) frameCallback = video.requestVideoFrameCallback(presented)
  }
  if (video.requestVideoFrameCallback) frameCallback = video.requestVideoFrameCallback(presented)
  document.addEventListener('visibilitychange', reset)
  const timer = setInterval(() => {
    const sample = playbackSample(video, drawnFrames?.())
    const progressed = Number.isFinite(sample.frames)
      ? sample.frames > (previous.frames ?? 0)
      : frameCallback == null && sample.currentTime > previous.currentTime
    previous = sample
    // Native controls allow intentional pauses. Do not exempt an initially paused
    // video: a hanging playlist/decoder may never reach the first play event.
    if (document.hidden || (started && video.controls && video.paused && !video.ended)) {
      reset()
    } else if (progressed) {
      progress()
    } else {
      const stalledMs = Math.round(performance.now() - lastProgress)
      if (stalledMs >= (started ? 15_000 : 20_000)) onStall({ ...sample, stalledMs })
    }
  }, 1000)
  return () => {
    stopped = true
    if (frameCallback != null) video.cancelVideoFrameCallback?.(frameCallback)
    clearInterval(timer)
    document.removeEventListener('visibilitychange', reset)
  }
}
