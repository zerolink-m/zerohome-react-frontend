import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import {
  canManageConnection,
  getConnection,
  patchConnection,
  deleteConnection,
  syncConnection,
} from '../api/connections'
import { describeApiError } from '../api/client'
import { useToast } from '../context/ToastContext'
import { useAuth } from '../context/AuthContext'
import { refreshDeviceAccess } from '../utils/dashboardRefresh'
import AllowedUsersManager from '../components/cams/AllowedUsersManager'
import DashCard from '../components/DashCard'
import Button from '../components/Button'
import InputField from '../components/InputField'
import Toggle from '../components/Toggle'
import ConfirmDialog from '../components/ConfirmDialog'
import ConnectionCredentials, {
  CONNECTION_PROVIDERS,
  TUYA_PROVIDER,
  connectionCredentialsFromMeta,
  connectionCredentialsToMeta,
} from '../components/connections/ConnectionCredentials'
import { colors } from '../styles/tokens'
import { formatUnixTs } from '../utils/format'
import { useLoadGate } from '../hooks/useLoadGate'
import PageLoader from '../components/PageLoader'

export default function ConnectionDetailPage() {
  const { id } = useParams()
  const toast = useToast()
  const navigate = useNavigate()
  const auth = useAuth()

  const [connection, setConnection] = useState(null)
  const current = connection != null && String(connection.id) === id
  const canManage = current && canManageConnection(connection, auth)
  const [loading, setLoading] = useState(true)
  const gate = useLoadGate(loading)

  const [name, setName] = useState('')
  const [enabled, setEnabled] = useState(1)
  const [savingMain, setSavingMain] = useState(false)

  const [credentials, setCredentials] = useState({})
  const [savingMeta, setSavingMeta] = useState(false)
  const [confirmMeta, setConfirmMeta] = useState(false)
  const isTuya = connection?.provider === TUYA_PROVIDER
  const originalCredentials = isTuya ? connectionCredentialsFromMeta(TUYA_PROVIDER, connection.meta ?? undefined) : null
  const tuyaMetaChanged = isTuya && ['access_id', 'endpoint', 'tuya_uid'].some(
    (key) => credentials[key] !== originalCredentials[key],
  )

  const [syncing, setSyncing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  function applyConnection(data) {
    setConnection(data)
    setName(data.name || '')
    setEnabled(data.enabled ? 1 : 0)
    setCredentials(connectionCredentialsFromMeta(data.provider, data.meta ?? undefined))
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    getConnection(id).then((data) => {
      if (!cancelled) applyConnection(data)
    }).catch((error) => {
      if (cancelled) return
      toast.error(describeApiError(error))
      navigate('/#connections', { replace: true })
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  async function handleSaveMain(e) {
    e.preventDefault()
    if (!canManage || savingMain) return
    setSavingMain(true)
    try {
      const updated = await patchConnection(id, {
        name,
        enabled: Number(enabled),
      })
      applyConnection(updated)
      refreshDeviceAccess(auth.uid)
      toast.success('Соединение обновлено')
    } catch (err) {
      toast.error(describeApiError(err))
    } finally {
      setSavingMain(false)
    }
  }

  function handleRequestSaveMeta(e) {
    e.preventDefault()
    if (!canManage || savingMeta) return
    if (isTuya && !credentials.access_secret.trim()) {
      if (tuyaMetaChanged) toast.error('Для изменения учётных данных введите Access secret')
      else toast.info('Учётные данные не изменились')
      return
    }
    setConfirmMeta(true)
  }

  async function handleSaveMeta() {
    // PATCH replaces meta in full; the API does not return the stored secret.
    if (!canManage || savingMeta || (isTuya && !credentials.access_secret.trim())) return
    const meta = connectionCredentialsToMeta(connection.provider, credentials)
    setSavingMeta(true)
    try {
      const updated = await patchConnection(id, { meta })
      applyConnection(updated)
      refreshDeviceAccess(auth.uid)
      setConfirmMeta(false)
      toast.success('Учётные данные обновлены')
    } catch (err) {
      toast.error(describeApiError(err))
    } finally {
      setSavingMeta(false)
    }
  }

  async function handleSync() {
    if (!canManage || syncing) return
    setSyncing(true)
    try {
      const updated = await syncConnection(id)
      applyConnection(updated)
      refreshDeviceAccess(auth.uid)
      toast.success('Синхронизация выполнена')
    } catch (err) {
      toast.error(describeApiError(err))
    } finally {
      setSyncing(false)
    }
  }

  async function handleDelete() {
    if (!canManage || deleting) return
    setDeleting(true)
    try {
      await deleteConnection(id)
      refreshDeviceAccess(auth.uid)
      toast.success('Соединение удалено')
      navigate('/')
    } catch (err) {
      toast.error(describeApiError(err))
      setDeleting(false)
    }
  }

  if (gate.busy) return <PageLoader gate={gate} />
  if (!current) return null

  const provider = CONNECTION_PROVIDERS.find(({ value }) => value === connection.provider)
  const providerLabel = provider?.label ?? connection.provider

  const header = (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24, gap: 12, flexWrap: 'wrap' }}>
      <div>
        <h1 style={{ fontSize: 20, marginBottom: 4, wordBreak: 'break-all' }}>
          {connection.name || `Соединение #${connection.id}`}
        </h1>
        <span style={{ fontSize: 12, color: colors.white[3] }}>
          id: {connection.id} · {providerLabel}
        </span>
      </div>
      <Button to="/#connections">← к списку</Button>
    </div>
  )

  if (!canManage) return (
    <div>
      {header}
      <DashCard>
        <p>Доступ по приглашению. Устройства этого соединения доступны на главной странице.</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 16 }}>
          <Button to="/#cams">Камеры</Button>
          <Button to="/#switches">Выключатели</Button>
        </div>
      </DashCard>
    </div>
  )

  return (
    <div>
      {header}
      <div style={{ display: 'grid', gap: 24 }}>
        <DashCard>
          <div
            style={{
              fontSize: 11,
              color: colors.white[3],
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              marginBottom: 16,
            }}
          >
            Информация
          </div>
          <form onSubmit={handleSaveMain}>
            <InputField
              label="Название"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={provider?.namePlaceholder}
            />
            <InputField label="Провайдер" value={providerLabel} onChange={() => {}} disabled />
            <div style={{ marginBottom: 16 }}>
              <span style={{ display: 'block', fontSize: 12, color: colors.white[4], marginBottom: 6 }}>
                Включено
              </span>
              <Toggle checked={enabled === 1} onChange={(v) => setEnabled(v ? 1 : 0)} aria-label="Включено" />
            </div>
            <Button variant="accent" type="submit" loading={savingMain}>
              Сохранить
            </Button>
          </form>
        </DashCard>

        {provider && (
          <DashCard>
            <div
              style={{
                fontSize: 11,
                color: colors.white[3],
                textTransform: 'uppercase',
                letterSpacing: '0.1em',
                marginBottom: 16,
              }}
            >
              Учётные данные ({providerLabel})
            </div>
            <form onSubmit={handleRequestSaveMeta}>
              <ConnectionCredentials
                key={connection.id}
                provider={connection.provider}
                value={credentials}
                onChange={setCredentials}
                editing
                tuyaMetaChanged={tuyaMetaChanged}
                disabled={savingMeta}
              />
              <Button variant="accent" type="submit" loading={savingMeta}>
                Обновить учётные данные
              </Button>
            </form>
          </DashCard>
        )}

        <DashCard>
          <div
            style={{
              fontSize: 11,
              color: colors.white[3],
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              marginBottom: 16,
            }}
          >
            Синхронизация
          </div>
          <div style={{ fontSize: 13, marginBottom: 8 }}>
            Последняя синхронизация:{' '}
            <span style={{ color: colors.white[3] }}>
              {connection.last_synced_at ? formatUnixTs(connection.last_synced_at) : '—'}
            </span>
          </div>
          {connection.last_sync_error && (
            <div
              style={{
                fontSize: 12,
                color: colors.statuses.red.text,
                marginBottom: 16,
                wordBreak: 'break-all',
              }}
            >
              Ошибка: {connection.last_sync_error}
            </div>
          )}
          <Button variant="accent" onClick={handleSync} loading={syncing} disabled={!connection.enabled}>
            Синхронизировать сейчас
          </Button>
          {!connection.enabled && <p style={{ color: 'var(--muted-text)', fontSize: 13, marginTop: 8 }}>Включите соединение перед синхронизацией.</p>}
        </DashCard>

        <DashCard>
          <div
            style={{
              fontSize: 11,
              color: colors.white[3],
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              marginBottom: 12,
            }}
          >
            Удаление
          </div>
          <div style={{ fontSize: 12, color: colors.white[4], marginBottom: 12 }}>
            Удаление соединения также удалит все связанные с ним авто-выключатели.
          </div>
          <Button
            onClick={() => setConfirmDelete(true)}
            style={{
              background: 'var(--status-red-bg)',
              border: '1px solid var(--status-red-border)',
              color: 'var(--status-red-text)',
            }}
          >
            Удалить соединение
          </Button>
        </DashCard>

        <DashCard>
          <AllowedUsersManager key={connection.id} connectionId={connection.id} />
        </DashCard>

        <div style={{ fontSize: 11, color: colors.white[2] }}>
          Добавлено: {formatUnixTs(connection.added_at)} · Обновлено:{' '}
          {formatUnixTs(connection.updated_at)}
        </div>
      </div>

      <ConfirmDialog
        open={confirmMeta}
        title="Обновить учётные данные?"
        message="Если вы привяжете другой аккаунт провайдера, все приглашения на это соединение будут отозваны."
        confirmLabel="Обновить"
        onCancel={() => setConfirmMeta(false)}
        onConfirm={handleSaveMeta}
        loading={savingMeta}
      />
      <ConfirmDialog
        open={confirmDelete}
        title="Удалить соединение?"
        message="Удалить соединение и все связанные auto-выключатели?"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={handleDelete}
        loading={deleting}
      />
    </div>
  )
}
