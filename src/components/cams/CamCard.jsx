import { useState, useEffect, useId, useRef } from 'react'
import { Link } from 'react-router'
import DashCard from '../DashCard'
import Spinner from '../Spinner'
import Button from '../Button'
import Pill from '../Pill'
import { isUfanetCamera } from '../../api/cams'
import { getValidAccessToken } from '../../api/client'
import { chooseMediaServer } from '../../api/endpoints'
import { timedFetch } from '../../utils/timingsLog'
import { getState } from '../../api/authStore'
import { sanitizeSnapshot } from '../../api/snapshots'

export default function CamCard({ cam }) {
  const isUfanet = isUfanetCamera(cam)
  const name = cam.name || (cam.address && !isUfanet
    ? `${cam.address}${cam.port ? `:${cam.port}` : ''}${cam.path || ''}`
    : `Камера #${cam.id}`)
  const [imageError, setImageError] = useState(null)
  const [imageSrc, setImageSrc] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const linkRef = useRef(null)
  const statusId = useId()
  const enabled = Boolean(cam.enabled)

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = null
    setImageError(null)
    setImageSrc(null)

    const fetchSnapshot = async () => {
      try {
        // Токен может ещё обновляться фоном (интерфейс открывается сразу) — ждём его.
        const token = await getValidAccessToken()
        if (controller.signal.aborted) return
        if (!token) {
          setImageError('Войдите в аккаунт, чтобы загрузить снимок')
          return
        }

        const response = await timedFetch(`${chooseMediaServer()}/cams/${cam.id}/snapshot`, {
          signal: controller.signal,
          headers: {
            'Authorization': `Bearer ${token}`,
          },
        })

        if (controller.signal.aborted) return
        if (!response.ok) {
          setImageError(response.status === 403 || response.status === 404
            ? 'Снимок недоступен'
            : 'Не удалось загрузить снимок')
          return
        }

        const blob = await response.blob()
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setImageSrc(objectUrl)
      } catch {
        if (!controller.signal.aborted) setImageError('Не удалось загрузить снимок')
      }
    }

    fetchSnapshot()

    return () => {
      controller.abort()
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [cam.id, attempt])

  return (
    <DashCard className="camera-card" style={{ minWidth: 0, padding: 0, overflow: 'hidden' }}>
      <Link
        ref={linkRef}
        className="card-open-link"
        to={`/cams/${cam.id}`}
        state={{ preview: sanitizeSnapshot(cam), uid: getState().uid }}
        aria-label={`Открыть камеру: ${name}`}
        aria-describedby={statusId}
      />
      <div className={imageError ? 'camera-preview has-error' : 'camera-preview'}>
        {imageSrc && !imageError ? (
          <img
            src={imageSrc}
            alt={name}
            onError={() => setImageError('Не удалось загрузить снимок')}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
            }}
          />
        ) : (
          imageError ? (
            <div className="camera-preview-error">
              <span role="status"><span className="camera-status-dot" aria-hidden="true" />{imageError}</span>
              <Button
                small
                className="card-action camera-preview-retry"
                style={{ background: '#303844', borderColor: '#788493', color: '#fff' }}
                aria-label={`Повторить загрузку снимка: ${name}`}
                onClick={(event) => {
                  if (event.currentTarget.matches(':focus-visible')) linkRef.current?.focus({ preventScroll: true })
                  setAttempt((a) => a + 1)
                }}
              >
                Повторить
              </Button>
            </div>
          ) : (
            <Spinner label="Загрузка снимка…" />
          )
        )}
      </div>

      <div style={{ padding: 16 }}>
        <div className="camera-card-name">
          {name}
        </div>
        <div className="camera-meta">
          <span id={statusId} className={enabled ? 'camera-status is-enabled' : 'camera-status'}>
            <span className="camera-status-dot" aria-hidden="true" />
            <span className="camera-status-text">{enabled ? 'Включена' : 'Выключена'}</span>
          </span>
          <span className="camera-id"><span className="camera-id-label">ID</span> {cam.id}</span>
          {isUfanet && <Pill variant="blue">Уфанет</Pill>}
        </div>
      </div>
    </DashCard>
  )
}
