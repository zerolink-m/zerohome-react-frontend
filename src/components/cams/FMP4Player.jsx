import { useEffect, useRef, useState } from 'react'
import { streamUrl, streamAuthHeaders } from '../../api/cams'
import { chooseMediaServer, markMediaServerFailed, servers } from '../../api/endpoints'
import { debugLog } from '../../utils/debugLog'
import { streamErrorDebug, streamErrorDebugEnabled } from '../../utils/streamErrorDebug'
import { watchLivePlayback, playbackSample } from '../../utils/livePlayback'
import { mediaContentType, mediaTransportFailure, readMediaError } from '../../utils/hlsDiagnostics'
import VideoControls from './VideoControls'
import StreamStages from './StreamStages'

const STREAM_STEPS = ['Запрос потока', 'Ответ сервера', 'Инициализация fMP4', 'Подготовка декодера', 'Первый кадр']
import {
  findBox,
  iterBoxes,
  readBoxType,
  concatChunks,
  parseMoof,
  findNextMdat,
  takeSegment,
  buildAacAudioSpecificConfig,
  findAudioParams,
} from '../../utils/fmp4'

const MAX_INIT_BYTES = 2 * 1024 * 1024
const MAX_PENDING_BYTES = 16 * 1024 * 1024
const MAX_APPEND_QUEUE = 256
const BUFFER_WINDOW_SECONDS = 30
const LIVE_EDGE_MAX_LAG = 2
const LIVE_EDGE_TARGET = 0.5
const MAX_VIDEO_FRAME_QUEUE = 12
const STREAM_IDLE_TIMEOUT_MS = 15_000

function findVideoAvcC(buf, moov) {
  for (const trak of iterBoxes(buf, moov.bodyStart, moov.end)) {
    if (trak.type !== 'trak') continue
    const mdia = findBox(buf, trak.bodyStart, trak.end, 'mdia')
    if (!mdia) continue
    const hdlr = findBox(buf, mdia.bodyStart, mdia.end, 'hdlr')
    if (!hdlr) continue
    const handlerType = readBoxType(buf, hdlr.bodyStart + 8)
    if (handlerType !== 'vide') continue
    const minf = findBox(buf, mdia.bodyStart, mdia.end, 'minf')
    const stbl = minf && findBox(buf, minf.bodyStart, minf.end, 'stbl')
    const stsd = stbl && findBox(buf, stbl.bodyStart, stbl.end, 'stsd')
    if (!stsd) continue
    const avc1 = findBox(buf, stsd.bodyStart + 8, stsd.end, 'avc1')
    if (!avc1) continue
    const avcC = findBox(buf, avc1.bodyStart + 78, avc1.end, 'avcC')
    if (avcC) return buf.slice(avcC.bodyStart, avcC.end)
  }
  return null
}

function avcCodecString(avcCBytes) {
  const hex = (n) => n.toString(16).padStart(2, '0')
  return `avc1.${hex(avcCBytes[1])}${hex(avcCBytes[2])}${hex(avcCBytes[3])}`
}

// FMP4 Player - извлечен из оригинального VideoStream.jsx
export default function FMP4Player({ camId, authToken, onError, onPlaying, onRetry }) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const gainNodeRef = useRef(null)
  const mutedRef = useRef(true)
  const [playbackMode, setPlaybackMode] = useState(null)
  const [stage, setStage] = useState(0)
  const [streamError, setStreamError] = useState(null)

  useEffect(() => {
    if (!camId) return
    const base = chooseMediaServer()
    const nodeIndex = servers.findIndex(server => server.address === base)
    const video = videoRef.current
    setStage(0)
    setStreamError(null)
    setPlaybackMode(null)
    let mode = 'init'
    let bytes = 0
    let pendingBytes = 0
    let queuedBytes = 0
    let drawnFrames = 0
    let cancelled = false
    let markedPlaying = false
    let currentStage = 0
    const advance = (next) => {
      if (!cancelled && next > currentStage) {
        currentStage = next
        setStage(next)
      }
    }
    const controller = new AbortController()
    let reader = null
    let idleTimer = null

    // --- MediaSource ---
    let mediaSource = null
    let sourceBuffer = null
    let objectUrl = null
    const appendQueue = []

    // --- WebCodecs fallback ---
    let videoDecoder = null
    let audioDecoder = null
    let audioContext = null
    let gainNode = null
    let rafId = null
    const frameQueue = []
    let awaitingKeyframe = true
    let videoSampleCounter = 0
    let audioSampleCounter = 0
    let nextAudioTime = 0

    const getDrawnFrames = () => mode === 'webcodecs' ? drawnFrames : undefined
    function report(event, fields = {}) {
      if (cancelled || !streamErrorDebugEnabled('fmp4')) return
      streamErrorDebug('fmp4', event, {
        camId, nodeIndex, stage: String(currentStage), mode, bytes, pendingBytes,
        queueLength: appendQueue.length, updating: sourceBuffer?.updating,
        sourceState: mediaSource?.readyState, ...playbackSample(video, getDrawnFrames()), ...fields,
      })
    }
    const stopWatch = watchLivePlayback(video, {
      drawnFrames: getDrawnFrames,
      onProgress: maybeMarkPlaying,
      onStall(sample) {
        report('stall', sample)
        fail('Воспроизведение потока остановилось', 'no-frames')
      },
    })

    function fail(message, reason, code) {
      if (cancelled) return
      report('failure', { reason, code })
      setStreamError({ message, stage: currentStage })
      cleanup()
      onError?.(message, { code, reason, serverAddress: base })
    }

    async function withIdleTimeout(start, message = 'Поток не прислал данные вовремя', transport = false) {
      idleTimer = setTimeout(() => {
        if (transport) markTransportFailure()
        fail(message, 'timeout')
      }, STREAM_IDLE_TIMEOUT_MS)
      try {
        return await start()
      } finally {
        clearTimeout(idleTimer)
      }
    }

    function markTransportFailure(error) {
      if (!cancelled && error?.name !== 'AbortError') markMediaServerFailed(base)
    }

    async function readChunk() {
      try {
        const chunk = await withIdleTimeout(() => reader.read(), undefined, true)
        if (cancelled) return null
        if (chunk.done) {
          fail('Соединение с потоком прервано', 'eof')
          return null
        }
        bytes += chunk.value.length
        return chunk.value
      } catch (e) {
        if (!cancelled) {
          report('read-error', { errorName: e.name })
          markTransportFailure(e)
          fail('Соединение с потоком прервано', 'read')
        }
        return null
      }
    }

    function maybeMarkPlaying() {
      if (!markedPlaying && !cancelled) {
        markedPlaying = true
        advance(STREAM_STEPS.length)
        if (onPlaying) onPlaying()
      }
    }

    // ---------- MediaSource ----------

    function enqueue(bytes) {
      queuedBytes += bytes.length
      if (queuedBytes > MAX_PENDING_BYTES || appendQueue.length >= MAX_APPEND_QUEUE) {
        fail('Буфер воспроизведения переполнен', 'append-backlog')
        return
      }
      appendQueue.push(bytes)
      drainQueue()
    }

    function drainQueue() {
      if (!sourceBuffer || sourceBuffer.updating || !appendQueue.length) return
      try {
        const next = appendQueue.shift()
        queuedBytes -= next.length
        sourceBuffer.appendBuffer(next)
      } catch (e) {
        report('append-error', { errorName: e.name })
        fail('Ошибка воспроизведения видеопотока', 'append')
      }
    }

    let trimming = false
    function trimBuffer() {
      if (!sourceBuffer || sourceBuffer.updating || !sourceBuffer.buffered.length) return
      const start = sourceBuffer.buffered.start(0)
      const end = sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1)
      // Removing less than a keyframe interval can leave the same buffered
      // range. Never reissue remove() forever on its own updateend event.
      if (end - start > BUFFER_WINDOW_SECONDS + 5) {
        try {
          sourceBuffer.remove(start, end - BUFFER_WINDOW_SECONDS)
          trimming = true
        } catch (e) {
          report('remove-error', { errorName: e.name })
        }
      }
    }

    function handleUpdateEnd() {
      if (cancelled) return
      if (trimming) trimming = false
      else trimBuffer()
      drainQueue()
    }

    function catchUpToLiveEdge() {
      if (!video || !video.buffered.length) return
      const end = video.buffered.end(video.buffered.length - 1)
      if (end - video.currentTime > LIVE_EDGE_MAX_LAG) {
        debugLog('mse', 'catching up', { end, currentTime: video.currentTime })
        video.currentTime = Math.max(0, end - LIVE_EDGE_TARGET)
      }
    }

    function handleVideoError() {
      if (cancelled) return
      fail('Ошибка воспроизведения видеопотока', 'video')
    }

    function handleBufferError() {
      fail('Ошибка декодирования видеопотока', 'source-buffer')
    }

    async function startMse(initSegment, leftover, mimeCodec) {
      mediaSource = new MediaSource()
      objectUrl = URL.createObjectURL(mediaSource)
      video.src = objectUrl

      await withIdleTimeout(() => new Promise((resolve) => {
        const done = () => {
          mediaSource.removeEventListener('sourceopen', done)
          controller.signal.removeEventListener('abort', done)
          resolve()
        }
        mediaSource.addEventListener('sourceopen', done)
        controller.signal.addEventListener('abort', done)
      }), 'Не удалось подготовить видеоплеер вовремя')
      if (cancelled) return

      try {
        sourceBuffer = mediaSource.addSourceBuffer(mimeCodec)
        sourceBuffer.mode = 'sequence'
        sourceBuffer.addEventListener('error', handleBufferError)
        sourceBuffer.addEventListener('updateend', handleUpdateEnd)
      } catch (e) {
        report('source-buffer-error', { errorName: e.name })
        fail('Браузер не поддерживает воспроизведение этого потока', 'unsupported')
        return
      }

      advance(4) // SourceBuffer открыт и принимает init-сегмент
      enqueue(initSegment)
      if (cancelled) return
      video.play().catch(e => report('play-rejected', { errorName: e.name }))

      let pending = leftover
      while (!cancelled) {
        while (!cancelled) {
          const framed = takeSegment(pending)
          if (!framed) break
          enqueue(framed.segment)
          pending = framed.rest
        }

        if (cancelled) return
        pendingBytes = pending.length
        if (pendingBytes > MAX_PENDING_BYTES) {
          fail('Некорректный фрагмент видеопотока', 'fragment-limit')
          return
        }
        const chunk = await readChunk()
        if (!chunk || cancelled) return
        pending = concatChunks([pending, chunk], pending.length + chunk.length)
      }
    }

    // ---------- WebCodecs fallback ----------

    function drawFrame(frame) {
      const canvas = canvasRef.current
      if (!canvas) throw new Error('Missing canvas')
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth
        canvas.height = frame.displayHeight
      }
      const ctx = canvas.getContext('2d')
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height)
    }

    function renderTick() {
      if (cancelled) return
      if (frameQueue.length) {
        const frame = frameQueue.shift()
        try {
          drawFrame(frame)
          drawnFrames++
          maybeMarkPlaying()
        } catch {
          fail('Ошибка отрисовки видеопотока', 'draw')
          return
        } finally {
          frame.close()
        }
      }
      if (!cancelled) rafId = requestAnimationFrame(renderTick)
    }

    function handleVideoFrame(frame) {
      if (cancelled) return frame.close()
      frameQueue.push(frame)
      if (frameQueue.length > MAX_VIDEO_FRAME_QUEUE) {
        frameQueue.shift().close()
      }
    }

    function handleAudioFrame(audioData) {
      if (cancelled || !audioContext || mutedRef.current || audioContext.state !== 'running') {
        audioData.close()
        return
      }
      const numChannels = audioData.numberOfChannels
      const numFrames = audioData.numberOfFrames
      let audioBuffer
      try {
        audioBuffer = audioContext.createBuffer(numChannels, numFrames, audioData.sampleRate)
        for (let ch = 0; ch < numChannels; ch++) {
          const channelData = new Float32Array(numFrames)
          audioData.copyTo(channelData, { planeIndex: ch, format: 'f32-planar' })
          audioBuffer.copyToChannel(channelData, ch)
        }
      } catch {
        return
      } finally {
        audioData.close()
      }
      const source = audioContext.createBufferSource()
      source.buffer = audioBuffer
      source.connect(gainNode)
      const now = audioContext.currentTime
      if (nextAudioTime < now) nextAudioTime = now + 0.05
      source.start(nextAudioTime)
      nextAudioTime += audioBuffer.duration
    }

    function handleVideoSample(bytes, keyframe) {
      const isKey = keyframe != null ? keyframe : awaitingKeyframe
      if (awaitingKeyframe && !isKey) return

      if (videoSampleCounter < 3) {
        debugLog('webcodecs', 'video sample', {
          num: videoSampleCounter,
          isKey,
          len: bytes.length,
        })
      }

      awaitingKeyframe = false
      try {
        videoDecoder.decode(
          new EncodedVideoChunk({
            type: isKey ? 'key' : 'delta',
            timestamp: videoSampleCounter++ * 1000,
            data: bytes,
          }),
        )
      } catch (e) {
        debugLog('webcodecs', 'decode error', { errorName: e.name })
      }
    }

    function handleAudioSample(bytes) {
      try {
        audioDecoder.decode(
          new EncodedAudioChunk({
            type: 'key',
            timestamp: audioSampleCounter++ * 1000,
            data: bytes,
          }),
        )
      } catch (e) {
        debugLog('webcodecs', 'audio decode error', { errorName: e.name })
      }
    }

    function handleFragment(buf, parsedMoof, mdat) {
      for (const [trackId, track] of parsedMoof.tracks) {
        for (const range of track.sampleRanges) {
          if (videoDecoder.decodeQueueSize > 512 || audioDecoder.decodeQueueSize > 1024) {
            fail('Очередь декодера переполнена', 'decode-backlog')
            return
          }
          if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
              range.start < mdat.bodyStart || range.end > mdat.end || range.start > range.end) {
            fail('Некорректный фрагмент видеопотока', 'sample-bounds')
            return
          }
          const bytes = buf.subarray(range.start, range.end)
          if (trackId === 1) handleVideoSample(bytes, range.keyframe)
          else if (trackId === 2) handleAudioSample(bytes)
        }
      }
    }

    async function startWebCodecs(initBuffer, moovEnd, avcC, codecString, moovBox) {
      const audioParams = findAudioParams(initBuffer, moovBox)

      videoDecoder = new VideoDecoder({
        output: handleVideoFrame,
        error: (e) => {
          report('decoder-error', { errorName: e.name })
          fail('Ошибка воспроизведения видеопотока', 'decoder')
        },
      })

      try {
        videoDecoder.configure({ codec: codecString, description: avcC })
      } catch (e) {
        report('configure-error', { errorName: e.name })
        fail('Не удалось настроить декодер видео', 'configure')
        return
      }

      audioContext = new (window.AudioContext || window.webkitAudioContext)()
      gainNode = audioContext.createGain()
      gainNode.gain.value = mutedRef.current ? 0 : 1
      gainNode.connect(audioContext.destination)
      gainNodeRef.current = gainNode

      audioDecoder = new AudioDecoder({
        output: handleAudioFrame,
        error: (e) => {
          report('audio-decoder-error', { errorName: e.name })
        },
      })

      try {
        audioDecoder.configure({
          codec: 'mp4a.40.2',
          sampleRate: audioParams.sampleRate,
          numberOfChannels: audioParams.numberOfChannels,
          description: buildAacAudioSpecificConfig({
            objectType: 2,
            sampleRate: audioParams.sampleRate,
            channelConfig: audioParams.numberOfChannels
          }),
        })
      } catch (e) {
        report('audio-configure-error', { errorName: e.name })
      }

      advance(4) // VideoDecoder настроен и цикл отрисовки запущен
      rafId = requestAnimationFrame(renderTick)

      let workBuffer = initBuffer
      let cursor = moovEnd
      while (!cancelled) {
        let progressed = true
        while (progressed) {
          progressed = false
          const moofBox = findBox(workBuffer, cursor, workBuffer.length, 'moof')
          if (!moofBox) break
          const mdatResult = findNextMdat(workBuffer, moofBox.end, workBuffer.length)
          if (!mdatResult) break
          const parsedMoof = parseMoof(workBuffer, moofBox)
          handleFragment(workBuffer, parsedMoof, mdatResult.mdat)
          if (cancelled) return
          cursor = mdatResult.mdat.end
          progressed = true
        }
        if (cursor > 0) {
          workBuffer = workBuffer.slice(cursor)
          cursor = 0
        }
        pendingBytes = workBuffer.length
        if (pendingBytes > MAX_PENDING_BYTES) {
          fail('Некорректный фрагмент видеопотока', 'fragment-limit')
          return
        }
        const chunk = await readChunk()
        if (!chunk || cancelled) return
        workBuffer = concatChunks([workBuffer, chunk], workBuffer.length + chunk.length)
      }
    }

    // ---------- Main start ----------

    async function start() {
      const url = streamUrl(camId, undefined, base)
      debugLog('stream', 'starting fmp4', { camId })

      const headers = authToken ? { Authorization: `Bearer ${authToken}` } : streamAuthHeaders()
      let res
      try {
        res = await withIdleTimeout(() => fetch(url, { headers, signal: controller.signal }), 'Сервер не ответил на запрос потока вовремя', true)
      } catch (e) {
        report('fetch-error', { errorName: e.name })
        markTransportFailure(e)
        fail('Не удалось подключиться к потоку', 'fetch')
        return
      }
      if (cancelled) return
      advance(1)

      const contentType = mediaContentType(res)
      if (!res.ok || !/^video\//i.test(res.headers.get('content-type') || '')) {
        const body = await withIdleTimeout(() => readMediaError(res)).catch(() => ({}))
        if (cancelled) return
        const result = { status: res.status, contentType, ...body }
        report('invalid-response', result)
        if (mediaTransportFailure(result)) markTransportFailure()
        fail('Не удалось запустить видеопоток', 'response', body.code)
        return
      }

      if (!res.body) {
        fail('Сервер не вернул тело потока', 'empty-body')
        return
      }
      reader = res.body.getReader()

      let initBuffer = new Uint8Array(0)
      let ftypBox = null
      let moovBox = null

      while (!cancelled && !moovBox) {
        pendingBytes = initBuffer.length
        const chunk = await readChunk()
        if (!chunk || cancelled) return
        initBuffer = concatChunks([initBuffer, chunk], initBuffer.length + chunk.length)
        if (!ftypBox) ftypBox = findBox(initBuffer, 0, initBuffer.length, 'ftyp')

        if (ftypBox) {
          advance(2)
          moovBox = findBox(initBuffer, ftypBox.end, initBuffer.length, 'moov')
          if (!moovBox) {
            const moofAfterFtyp = findBox(initBuffer, ftypBox.end, initBuffer.length, 'moof')
            if (moofAfterFtyp) {
              fail('Сервер не отдал инициализацию потока', 'no-init')
              return
            }
          }
        }

        if ((moovBox?.end ?? initBuffer.length) > MAX_INIT_BYTES) {
          fail('Некорректный формат потока', 'init-limit')
          return
        }
      }

      if (cancelled) return

      advance(3) // ftyp и moov получены полностью
      const avcC = findVideoAvcC(initBuffer, moovBox)
      if (!avcC || avcC.length < 4) {
        fail('Не удалось определить параметры видео потока', 'no-codec')
        return
      }

      const codecString = avcCodecString(avcC)
      const mimeCodec = `video/mp4; codecs="${codecString},mp4a.40.2"`

      const mseSupported = typeof window.MediaSource !== 'undefined' && window.MediaSource.isTypeSupported(mimeCodec)

      if (mseSupported) {
        mode = 'mse'
        setPlaybackMode(mode)
        await startMse(initBuffer.slice(0, moovBox.end), initBuffer.slice(moovBox.end), mimeCodec)
        return
      }

      if (typeof window.VideoDecoder !== 'undefined' && typeof window.AudioDecoder !== 'undefined') {
        mode = 'webcodecs'
        setPlaybackMode(mode)
        await startWebCodecs(initBuffer, moovBox.end, avcC, codecString, moovBox)
        return
      }

      fail('Браузер не поддерживает воспроизведение этого потока', 'unsupported')
    }

    let cleanedUp = false
    function cleanup() {
      if (cleanedUp) return
      cleanedUp = true
      cancelled = true
      stopWatch()
      video.removeEventListener('error', handleVideoError)
      video.removeEventListener('timeupdate', catchUpToLiveEdge)
      appendQueue.length = 0
      clearTimeout(idleTimer)
      controller.abort()
      if (reader) reader.cancel().catch(() => {})

      if (sourceBuffer) {
        try {
          sourceBuffer.removeEventListener('updateend', handleUpdateEnd)
          sourceBuffer.removeEventListener('error', handleBufferError)
          if (mediaSource.readyState === 'open' && sourceBuffer.updating) sourceBuffer.abort()
        } catch (e) {}
      }
      try {
        if (mediaSource && mediaSource.readyState === 'open') mediaSource.endOfStream()
      } catch (e) {}
      if (video) {
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl)

      if (rafId != null) cancelAnimationFrame(rafId)
      frameQueue.forEach((frame) => frame.close())
      frameQueue.length = 0
      try {
        if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close()
      } catch (e) {}
      try {
        if (audioDecoder && audioDecoder.state !== 'closed') audioDecoder.close()
      } catch (e) {}
      try {
        if (audioContext && audioContext.state !== 'closed') audioContext.close().catch(() => {})
      } catch (e) {}
      gainNodeRef.current = null
    }

    video.addEventListener('error', handleVideoError)
    video.addEventListener('timeupdate', catchUpToLiveEdge)

    start().catch(e => {
      report('exception', { errorName: e.name })
      fail('Не удалось воспроизвести поток', 'exception')
    })
    return cleanup
  }, [camId, authToken, onError, onPlaying])

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        style={{
          width: '100%',
          height: '100%',
          display: playbackMode === 'webcodecs' ? 'none' : 'block',
          objectFit: 'contain',
        }}
      />
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: playbackMode === 'webcodecs' ? 'block' : 'none',
          objectFit: 'contain',
        }}
      />
      <StreamStages steps={STREAM_STEPS} stage={stage} finished={stage === STREAM_STEPS.length} error={streamError?.message} failedStage={streamError?.stage} onRetry={onRetry} />
      <VideoControls showControls={stage === STREAM_STEPS.length && !streamError} videoRef={videoRef} onMuteChange={(muted) => {
        mutedRef.current = muted
        const gain = gainNodeRef.current
        if (!gain) return
        gain.gain.value = muted ? 0 : 1
        if (!muted && gain.context.state === 'suspended') gain.context.resume().catch(() => {})
      }} />
    </div>
  )
}
