import { useEffect, useRef, useState } from 'react'
import { useRecoveryRetry } from '../../hooks/useRecoveryRetry'
import Button from '../Button'
import { chooseMediaServer } from '../../api/endpoints'

export default function RecordingVideo({ getSrc, errorMessage = 'Не удалось воспроизвести запись.' }) {
  const [src, setSrc] = useState(null)
  const [failed, setFailed] = useState(false)
  const baseRef = useRef(null)
  const position = useRef(0)
  useRecoveryRetry(failed, () => choose())

  function choose(retry = false) {
    const excluded = retry && baseRef.current ? new Set([baseRef.current]) : undefined
    baseRef.current = chooseMediaServer(excluded)
    setSrc(getSrc(baseRef.current))
    setFailed(false)
  }

  useEffect(() => {
    if (!baseRef.current) choose()
  }, [getSrc])

  if (!src) return null

  if (failed) {
    return (
      <div>
        <p role="alert">{errorMessage}</p>
        <Button small onClick={() => choose(true)}>Повторить</Button>
      </div>
    )
  }

  return (
    <video
      controls
      autoPlay
      playsInline
      style={{ display: 'block', width: '100%', maxHeight: '65vh', borderRadius: 14, background: '#000' }}
      src={src}
      onTimeUpdate={event => {
        if (event.currentTarget.readyState > 0) position.current = event.currentTarget.currentTime
      }}
      onLoadedMetadata={event => {
        const video = event.currentTarget
        if (position.current > 0 && position.current < video.duration) video.currentTime = position.current
      }}
      onError={() => setFailed(true)}
    />
  )
}
