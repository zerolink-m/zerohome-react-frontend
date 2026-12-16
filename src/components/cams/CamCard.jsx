import { useState, useEffect, useId, useRef } from 'react'
import { Link } from 'react-router'
import DashCard from '../DashCard'
import Spinner from '../Spinner'
import Button from '../Button'
import Pill from '../Pill'
import { fetchCameraSnapshot, isUfanetCamera } from '../../api/cams'
import { getState } from '../../api/authStore'
import { useRecoveryRetry } from '../../hooks/useRecoveryRetry'
import { useDashboardRefreshKey } from '../../utils/dashboardRefresh'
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
  const refreshKey = useDashboardRefreshKey()
  const previousRefresh = useRef(refreshKey)
  const retryOnRecovery = useRef(false)
  useRecoveryRetry(imageError && retryOnRecovery.current, () => setAttempt(value => value + 1))
  useEffect(() => {
    if (previousRefresh.current !== refreshKey && imageError) setAttempt(value => value + 1)
    previousRefresh.current = refreshKey
  }, [refreshKey, imageError])

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = null
    retryOnRecovery.current = false
    setImageError(null)
    setImageSrc(null)

    const fetchSnapshot = async () => {
      try {
        const blob = await fetchCameraSnapshot(cam.id, controller.signal, () => {
          const rect = linkRef.current?.getBoundingClientRect()
          return rect && rect.bottom > 0 && rect.top < window.innerHeight
        })
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setImageSrc(objectUrl)
      } catch (error) {
        if (!controller.signal.aborted) {
          retryOnRecovery.current = error.httpStatus === 0 || error.httpStatus == null
          setImageError([403, 404].includes(error.httpStatus) && error.details != null
            ? 'Снимок недоступен' : 'Не удалось загрузить снимок')
        }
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
