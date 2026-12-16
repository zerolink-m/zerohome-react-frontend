import { useEffect, useId, useRef, useState } from 'react'
import { hlsArchivePlaylistUrl } from '../../api/streaming'
import { chooseMediaServer, markMediaServerFailed } from '../../api/endpoints'
import { isHlsTransportFailure } from './HLSPlayer'
import { streamErrorDebug } from '../../utils/streamErrorDebug'
import { useRecoveryRetry } from '../../hooks/useRecoveryRetry'
import { getValidAccessToken } from '../../api/client'
import { formatUnixTs, localInputToUnixTs, unixTsToLocalInput } from '../../utils/format'
import { colors } from '../../styles/tokens'
import Button from '../Button'
import DashCard from '../DashCard'
import InputField from '../InputField'

const MAX_DURATION = 86400
const STARTUP_TIMEOUT = 30_000
const hintStyle = { fontSize: 13, lineHeight: 1.5, color: 'var(--muted-text)' }

function archiveErrorMessage(Hls, data) {
  const { details, response } = data
  if (details === Hls.ErrorDetails.LEVEL_EMPTY_ERROR) return 'В выбранном интервале нет записей. Попробуйте изменить дату, время или длительность.'
  switch (response?.code) {
    case 400: return 'Облачный архив отключён или выбранный интервал недоступен.'
    case 401: return 'Сессия недействительна. Войдите заново, чтобы открыть архив.'
    case 403: return 'У вас нет доступа к облачному архиву этой камеры.'
    case 404: return details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR
      ? 'Облачный архив недоступен для этой камеры, выбранного интервала или вашего аккаунта.'
      : 'Часть записи недоступна. Попробуйте выбрать другой интервал.'
    case 429: return 'Слишком много запросов к архиву. Повторите попытку позже.'
    case 502: return 'Провайдер не предоставил запись за выбранный интервал. Попробуйте другой интервал или повторите попытку позже.'
    default: return 'Не удалось воспроизвести облачный архив. Проверьте выбранный интервал и повторите попытку.'
  }
}

function CloudArchivePlayer({ camId, start, duration }) {
  const videoRef = useRef(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const retry = () => {
    setLoading(true)
    setError('')
    setRevision(value => value + 1)
  }
  useRecoveryRetry(error, retry)

  useEffect(() => {
    const video = videoRef.current
    let hls
    let stopped = false
    let ready = false
    const timeout = setTimeout(() => fail('Архив не загрузился вовремя. Повторите попытку или выберите другой интервал.'), STARTUP_TIMEOUT)

    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timeout)
      video.removeEventListener('canplay', onReady)
      video.removeEventListener('error', onMediaError)
      hls?.destroy()
      video.pause()
      video.removeAttribute('src')
      video.load()
    }

    function fail(message) {
      if (stopped) return
      stop()
      setLoading(false)
      setError(message)
    }

    function onReady() {
      if (stopped) return
      ready = true
      clearTimeout(timeout)
      setLoading(false)
    }

    function onMediaError() {
      fail('Не удалось воспроизвести облачный архив. Проверьте выбранный интервал и повторите попытку.')
    }

    async function load() {
      try {
        const canPlayNative = video.canPlayType('application/vnd.apple.mpegurl')
        const Hls = await import('hls.js').then(module => module.default, () => null)
        if (stopped) return
        if (!Hls?.isSupported() && !canPlayNative) {
          fail(Hls ? 'Браузер не поддерживает воспроизведение HLS.' : 'Не удалось загрузить HLS-плеер. Повторите попытку.')
          return
        }

        const token = await getValidAccessToken()
        if (stopped) return
        if (!token) {
          fail('Войдите в аккаунт, чтобы открыть облачный архив.')
          return
        }
        // Relative playlist resources inherit this endpoint; external URIs are left as supplied.
        const base = chooseMediaServer()
        const url = hlsArchivePlaylistUrl(camId, { start, duration }, base)
        if (Hls?.isSupported()) {
          hls = new Hls({ lowLatencyMode: false, startPosition: 0 })
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (stopped) return
            if (data.fatal || (!ready && data.details === Hls.ErrorDetails.LEVEL_EMPTY_ERROR)) {
              streamErrorDebug('hls', 'archive-error', { camId, type: data.type, details: data.details, status: data.response?.code, fatal: data.fatal })
              if (isHlsTransportFailure(Hls, data, url, base)) markMediaServerFailed(base)
              fail(archiveErrorMessage(Hls, data))
            }
          })
          hls.loadSource(url)
          if (!stopped) hls.attachMedia(video)
        } else {
          video.src = url
        }
      } catch {
        onMediaError()
      }
    }

    video.addEventListener('canplay', onReady)
    video.addEventListener('error', onMediaError)
    load()
    return stop
  }, [camId, start, duration, revision])

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <p style={hintStyle}>Выбранный интервал: {formatUnixTs(start)} · {duration} сек.</p>
      {error && <div role="alert" style={{ color: colors.statuses.red.text, lineHeight: 1.5 }}>{error}{' '}
        <Button small onClick={retry}>Повторить</Button>
      </div>}
      {!error && (
        <video
          ref={videoRef}
          aria-label="Видеозапись из облачного архива"
          autoPlay
          controls
          muted
          playsInline
          style={{ display: 'block', width: '100%', aspectRatio: '16 / 9', maxHeight: '65vh', objectFit: 'contain', background: colors.bg, borderRadius: 12 }}
        />
      )}
      {loading && <p role="status" style={hintStyle}>Загрузка облачного архива…</p>}
    </div>
  )
}

export default function CloudArchive({ camId }) {
  const [localStart, setLocalStart] = useState('')
  const [durationInput, setDurationInput] = useState('300')
  const [selection, setSelection] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const startId = useId()
  const durationId = useId()
  const playButton = useRef(null)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  function play(event) {
    event.preventDefault()
    const start = localInputToUnixTs(localStart)
    const duration = Number(durationInput)
    const startField = event.currentTarget.elements.namedItem('start')
    if (!Number.isSafeInteger(start) || start < 1 || unixTsToLocalInput(start) !== localStart) {
      startField.setCustomValidity('Введите существующие дату и время для вашего часового пояса.')
      startField.reportValidity()
      return
    }
    if (!Number.isSafeInteger(duration) || duration < 1 || duration > MAX_DURATION) return
    setSelection({ start, duration })
    setAttempt(value => value + 1)
  }

  return (
    <DashCard>
      <div style={{ display: 'grid', gap: 16 }}>
        <p style={hintStyle}>Укажите начало и длительность записи. Облачный архив доступен только для поддерживаемых камер и не открывается по ссылке для общего доступа.</p>
        <form onSubmit={play} style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            <div style={{ flex: '1 1 240px', minWidth: 0, maxWidth: 360 }}>
              <InputField
                id={startId}
                aria-describedby={`${startId}-hint`}
                label="Дата и время начала"
                name="start"
                type="datetime-local"
                value={localStart}
                required
                onChange={(event) => {
                  event.target.setCustomValidity('')
                  setLocalStart(event.target.value)
                }}
              />
              <p id={`${startId}-hint`} style={hintStyle}>Местное время устройства{timeZone ? ` (${timeZone})` : ''}.</p>
            </div>
            <div style={{ flex: '1 1 180px', minWidth: 0, maxWidth: 240 }}>
              <InputField
                id={durationId}
                aria-describedby={`${durationId}-hint`}
                label="Длительность, сек."
                type="number"
                value={durationInput}
                min={1}
                max={MAX_DURATION}
                step={1}
                required
                onChange={(event) => setDurationInput(event.target.value)}
              />
              <p id={`${durationId}-hint`} style={hintStyle}>От 1 до 86 400 секунд (24 часа).</p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Button ref={playButton} type="submit" variant="accent" style={{ minHeight: 44 }}>Открыть запись</Button>
            {selection && <Button style={{ minHeight: 44 }} onClick={() => {
              playButton.current?.focus()
              setSelection(null)
            }}>Закрыть запись</Button>}
          </div>
        </form>
        {selection && <CloudArchivePlayer key={`${camId}-${attempt}`} camId={camId} {...selection} />}
      </div>
    </DashCard>
  )
}
