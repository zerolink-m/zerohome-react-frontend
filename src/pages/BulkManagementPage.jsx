import { useEffect, useRef, useState } from 'react'
import { isRecoverableRead } from '../hooks/useDetailRead'
import { useRecoveryRetry } from '../hooks/useRecoveryRetry'
import { useSearchParams } from 'react-router'
import { ApiError, describeApiError } from '../api/client'
import { CODES } from '../api/codes'
import { BULK_LIMIT, bulkResources, parseBulkRows, splitBulkResult } from '../api/bulkManagement'
import { flattenSwitches, getSwitchesBulk } from '../api/switches'
import { listRecordings } from '../api/cams'
import { SKUD_PROTOCOL } from '../components/switches/OpenSwitchButton'
import { useAuth } from '../context/AuthContext'
import Button from '../components/Button'
import ConfirmDialog from '../components/ConfirmDialog'
import DashCard from '../components/DashCard'
import InputField from '../components/InputField'
import Pagination from '../components/Pagination'
import SelectField from '../components/SelectField'
import T from '../styles/tokens'
import { formatUnixTs } from '../utils/format'
import { refreshDeviceAccess } from '../utils/dashboardRefresh'

const wrap = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }
const compact = { ...wrap, justifyContent: 'space-between' }
const help = { color: 'var(--muted-text)', fontSize: '0.8125rem', lineHeight: 1.5 }
const touch = { minHeight: 44 }
const byId = row => String(row.id)
const shareKinds = { record: 'Запись', stream: 'Трансляция', device_use: 'Выключатель' }
const deviceLabels = new Map([['cams', 'Камера'], ['switches', 'Выключатель'], ['connections', 'Соединение']])

function titleFor(row, type) {
  const title = type === 'shares' ? shareKinds[row.type] : type === 'sessions' ? row.ua : row.name || row.email
  return title || `#${row.id}`
}

function rowDescription(row) {
  const fields = [`#${row.id}`, row.email, row.provider || row.control_protocol || row.protocol]
  if (row.device_type && row.device_id != null) fields.push(`${deviceLabels.get(row.device_type) ?? 'Устройство'} #${row.device_id}`)
  if (row.uid != null) fields.push(`Пользователь #${row.uid}`)
  if (row.status) fields.push(({ pending: 'Ожидает ответа', accepted: 'Принято' })[row.status] || row.status)
  if (row.enabled != null) fields.push(row.enabled ? 'Включено' : 'Отключено')
  if (typeof row.local_connections_allowed === 'boolean') {
    fields.push(row.local_connections_allowed ? 'Локальные подключения разрешены' : 'Локальные подключения запрещены')
  }
  if (row.expires_at) fields.push(`Действует до ${formatUnixTs(row.expires_at)}`)
  return fields.filter(Boolean).join(' · ')
}

function shareUrl(row, openOnly, recordingId) {
  const kind = { stream: 'stream', record: 'record', device_use: 'switch' }[row.type]
  if (!kind || !row.token || row.device_id == null) return null
  const params = new URLSearchParams({ token: row.token })
  if (kind === 'record') {
    if (recordingId == null) return null
    params.set('recording', recordingId)
    if (row.filename) params.set('filename', row.filename)
  }
  if (kind === 'switch' && openOnly) params.set('control', 'open')
  return `${window.location.origin}/share/${kind}/${encodeURIComponent(row.device_id)}?${params}`
}

function LinkValue({ label, value }) {
  return <input aria-label={label} readOnly value={value} onFocus={event => event.target.select()} style={{ ...T.input, marginTop: 8 }} />
}

function RecordingShareResult({ row, number }) {
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const { device_id: camId, filename } = row
  function retryLookup() {
    setResult(null)
    setAttempt(previous => previous + 1)
  }
  useRecoveryRetry(result?.recoverable, retryLookup)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!filename) throw new Error('Сервер не вернул имя файла.')
        const { items } = await listRecordings(camId, {
          search_column: 'filename', search_method: 'equals', search: filename, limit: 2,
        })
        const matches = items.filter(item => item.filename === filename)
        if (matches.length !== 1 || !matches[0].id) throw new Error('Не удалось однозначно найти запись по имени файла.')
        if (active) setResult({ id: matches[0].id })
      } catch (error) {
        if (active) setResult({ error: describeApiError(error), recoverable: isRecoverableRead(error) })
      }
    }
    load()
    return () => { active = false }
  }, [camId, filename, attempt])

  if (!result) return <p role="status" style={help}>Ищем ID записи для ссылки {number}…</p>
  if (result.error) return (
    <div style={{ marginTop: 8 }}>
      <p role="alert" style={help}>Ссылка {number} создана. {result.error} Токен доступен ниже.</p>
      <LinkValue label={`Токен ссылки ${number}`} value={row.token} />
      <Button small style={touch} onClick={retryLookup}>Повторить поиск записи</Button>
    </div>
  )
  return <LinkValue label={`Новая ссылка ${number}`} value={shareUrl(row, false, result.id)} />
}

function choices(type, resource) {
  const list = [{ value: 'get', label: 'Получить сведения' }]
  if (resource.getOne) list.push({ value: 'getOne', label: 'Получить по одному ID' })
  if (resource.patch) {
    list.push(...(type === 'users'
      ? [{ value: 'enable', label: 'Разрешить локальные подключения' }, { value: 'disable', label: 'Запретить локальные подключения' }]
      : [{ value: 'enable', label: 'Включить' }, { value: 'disable', label: 'Отключить' }]))
  }
  list.push({ value: 'remove', label: resource.removeLabel || 'Удалить' })
  return list
}

function BatchResult({ result, type, onDismiss }) {
  if (!result) return null
  const { succeeded, failed, action, openOnlyIds } = result
  const reading = action === 'get' || action === 'getOne'
  const shareRows = type === 'shares' && action === 'create' ? succeeded.filter(row => row.token) : []
  return (
    <DashCard style={{ marginTop: 16 }}>
      <div style={compact}>
        <strong role="status">{reading ? `Получено: ${succeeded.length}` : `Успешно: ${succeeded.length} · Ошибок: ${failed.length}`}</strong>
        <Button small onClick={onDismiss} style={touch}>Скрыть результат</Button>
      </div>
      {reading && succeeded.length > 0 && <ul>
        {succeeded.map(row => <li key={row.id} style={{ ...help, overflowWrap: 'anywhere' }}>{titleFor(row, type)} — {rowDescription(row)}</li>)}
      </ul>}
      {failed.length > 0 && <ul>
        {failed.map((row, index) => <li key={index} style={{ ...help, overflowWrap: 'anywhere' }}>
          {action === 'create' ? `Строка ${Number(row.id ?? index) + 1}` : `#${row.id}`}{row.error?.code ? `: код ${row.error.code}` : ''}
          {action !== 'create' && typeof row.error?.error === 'string' ? ` — ${row.error.error}` : ''}
        </li>)}
      </ul>}
      {shareRows.length > 0 && <div style={{ marginTop: 12 }}>
        <p style={help}>Скопируйте ссылки сейчас: при повторном чтении токены не выдаются.</p>
        {shareRows.map((row, i) => row.type === 'record'
          ? <RecordingShareResult key={row.id} row={row} number={i + 1} />
          : <LinkValue key={row.id} label={`Новая ссылка ${i + 1}`} value={shareUrl(row, openOnlyIds?.has(String(row.device_id)))} />)}
      </div>}
    </DashCard>
  )
}

function BatchWorkspace({ type, resource, auth, userId }) {
  const max = resource.limit ?? BULK_LIMIT
  const [page, setPage] = useState({ offset: 0, limit: 25 })
  const [revision, setRevision] = useState(0)
  const key = `${page.offset}:${page.limit}:${revision}`
  const [response, setResponse] = useState(null)
  const [selected, setSelected] = useState([])
  const [action, setAction] = useState('get')
  const [partial, setPartial] = useState(true)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(null)
  const [result, setResult] = useState(null)
  const [problem, setProblem] = useState('')
  const [failedRead, setFailedRead] = useState(null)
  const [draft, setDraft] = useState('')
  const busyRef = useRef(false)
  const current = response?.key === key ? response : null
  const items = current?.data?.items ?? []
  const rows = type === 'switches' ? flattenSwitches(items) : items
  const actions = choices(type, resource)
  const actionLabel = actions.find(choice => choice.value === action).label
  const isRead = action === 'get' || action === 'getOne'
  const eligible = rows.filter(row => isRead || resource.canWrite(row, auth, userId))
  const ids = eligible.filter(row => selected.includes(byId(row))).map(byId)
  const retryList = () => setRevision(value => value + 1)
  useRecoveryRetry(current?.recoverable, retryList)
  // A changed selection (even if later restored) invalidates the failed read.
  const canRetrySelection = isRead && !busy && !pending && failedRead?.selection === selected &&
    failedRead.action === action && failedRead.key === key
  function retrySelection() {
    if (canRetrySelection) execute({ action, ids })
  }
  useRecoveryRetry(canRetrySelection, retrySelection)
  const args = resource.scoped ? [userId] : []

  useEffect(() => {
    let active = true
    const listArgs = resource.scoped ? [userId, page] : [page]
    resource.list(...listArgs).then(data => {
      if (!active) return
      if (page.offset > 0 && page.offset >= data.total) {
        setPage({ ...page, offset: Math.max(0, Math.ceil(data.total / page.limit) - 1) * page.limit })
        return
      }
      setResponse({ key, data })
    }).catch(error => { if (active) setResponse({ key, error: describeApiError(error), recoverable: isRecoverableRead(error) }) })
    return () => { active = false }
  }, [key, page, resource, userId])

  function changeAction(event) {
    setAction(event.target.value)
    setSelected([])
    setProblem('')
  }

  function toggle(id) {
    setSelected(previous => action === 'getOne'
      ? previous.includes(id) ? [] : [id]
      : previous.includes(id) ? previous.filter(value => value !== id)
        : previous.length < max ? [...previous, id] : previous)
  }

  async function execute(job) {
    if (busyRef.current) return
    setFailedRead(null)
    busyRef.current = true
    setBusy(true)
    setProblem('')
    setResult(null)
    const { action: kind, ids: targets, rows: records } = job
    const read = kind === 'get' || kind === 'getOne'
    const options = { partial_allowed: partial }
    try {
      let reply
      if (kind === 'get') reply = await resource.get(...args, targets)
      else if (kind === 'getOne') reply = [await resource.getOne(targets[0])]
      else if (kind === 'remove') reply = await resource.remove(...args, targets, options)
      else if (kind === 'create') reply = await resource.create(records, options)
      else {
        const enabled = kind === 'enable'
        const patch = type === 'users' ? { local_connections_allowed: enabled } : { enabled: Number(enabled) }
        reply = await resource.patch(targets, targets.map(() => patch), options)
      }
      const outcome = splitBulkResult(reply)
      let openOnlyIds
      if (kind === 'create' && type === 'shares') {
        const switchIds = [...new Set(outcome.succeeded.filter(row => row.type === 'device_use').map(row => row.device_id))]
        // Link creation already succeeded; enriching the link must not hide its token on a read error.
        if (switchIds.length) {
          const switches = await getSwitchesBulk(switchIds).catch(() => [])
          openOnlyIds = new Set(switches.filter(row => row.control_protocol === SKUD_PROTOCOL).map(byId))
        }
      }
      setResult({ ...outcome, action: kind, openOnlyIds })
      if (!read) {
        if (kind === 'create') {
          const failedPositions = new Set(outcome.failed.map(row => row.id))
          const failedRecords = records.filter((_, index) => failedPositions.has(index))
          if (failedRecords.length === records.length - outcome.succeeded.length) {
            setDraft(failedRecords.length ? JSON.stringify(failedRecords, null, 2) : '')
          } else {
            setProblem('Сервер вернул неполный результат. Сверьте созданные объекты перед повтором.')
          }
        } else {
          setSelected(outcome.failed.filter(row => row.id != null).map(byId))
        }
        if (outcome.succeeded.length) refreshDeviceAccess(auth.uid)
        setRevision(value => value + 1)
      }
    } catch (error) {
      const outcome = splitBulkResult(error instanceof ApiError ? error.data?.[resource.wireKey ?? type] : null)
      if (outcome.failed.length) setResult({ ...outcome, action: kind })
      const invitationConflict = type === 'invitations' && [CODES.INVITATION_ALREADY_EXISTS, CODES.INVITATION_OWNER_FORBIDDEN].includes(error?.code)
      if (read && isRecoverableRead(error)) setFailedRead({ action: kind, selection: selected, key })
      if (!read && isRecoverableRead(error)) {
        setProblem('Нет подтверждения от сервера. Проверьте результат перед повторной отправкой.')
      } else if (kind === 'create' && error instanceof ApiError && !invitationConflict) {
        setProblem(`Не удалось создать объекты (код ${error.code}). Проверьте формат и обязательные поля.`)
      } else setProblem(describeApiError(error))
    } finally {
      busyRef.current = false
      setBusy(false)
      setPending(null)
    }
  }

  function submitCreate(event) {
    event.preventDefault()
    setFailedRead(null)
    try {
      const records = parseBulkRows(draft, max)
      setPending({ action: 'create', rows: records })
      setProblem('')
    } catch (error) { setProblem(error.message) }
  }

  const destructive = pending?.action === 'remove'
  const confirmLabel = pending?.action === 'create' ? 'Создать' : actionLabel

  return (
    <>
      <DashCard style={{ marginTop: 16 }}>
        <div style={wrap}>
          <SelectField label="Действие над выбранными" options={actions} value={action} onChange={changeAction} disabled={busy} style={{ flex: '1 1 235px', marginBottom: 0 }} />
          <span style={help} aria-live="polite">Выбрано: {ids.length} / {max}</span>
        </div>
        <p style={{ ...help, margin: '12px 0' }}>Выбор действует на текущей странице. Для изменения доступны только объекты, которыми можно управлять.</p>
        {type === 'sessions' && String(userId) === String(auth.uid) && auth.sid == null && <p style={help}>API не сообщает ID текущей сессии, поэтому завершение собственных сессий здесь недоступно.</p>}
        <div style={{ ...wrap, marginBottom: 12 }}>
          {action !== 'getOne' && <Button style={touch} small disabled={busy || !eligible.length} onClick={() => setSelected(eligible.slice(0, max).map(byId))}>Выбрать на странице</Button>}
          <Button style={touch} small disabled={busy || !selected.length} onClick={() => setSelected([])}>Снять выбор</Button>
          <Button style={touch} small variant={action === 'remove' ? 'danger' : 'accent'} disabled={!ids.length || (action === 'getOne' && ids.length !== 1)} loading={busy && !pending} onClick={() => {
            const job = { action, ids }
            if (isRead) execute(job)
            else setPending(job)
          }}>{actionLabel}</Button>
        </div>
        {!current ? <p role="status" style={help}>Загрузка списка…</p> : current.error ? <div style={wrap}>
          <span role="alert">{current.error}</span>
          <Button small onClick={retryList}>Повторить</Button>
        </div> : rows.length === 0 ? <p style={help}>Объектов нет.</p> : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {rows.map(row => {
              const id = byId(row)
              const allowed = isRead || resource.canWrite(row, auth, userId)
              const checked = allowed && selected.includes(id)
              const disabled = busy || !allowed || (!checked && ids.length >= max)
              return (
                <li key={id} style={{ borderTop: '1px solid var(--w10)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', minHeight: 44, gap: 12, padding: '8px 0', cursor: allowed && !busy ? 'pointer' : 'default' }}>
                    <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(id)} style={{ width: 18, height: 18, flexShrink: 0 }} />
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      <strong>{titleFor(row, type)}</strong><br />
                      <small style={help}>{rowDescription(row)}{!allowed && ' · Только просмотр'}</small>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        {current?.data && !busy && <Pagination {...page} maxLimit={max} total={current.data.total} onChange={patch => {
          setPage(previous => ({ ...previous, ...patch }))
          setSelected([])
        }} />}
      </DashCard>
      <label style={{ display: 'flex', alignItems: 'center', gap: 12, ...touch, marginTop: 8 }}>
        <input type="checkbox" checked={partial} disabled={busy} onChange={event => setPartial(event.target.checked)} style={{ flexShrink: 0 }} />
        <span>Разрешить частичный успех при изменении</span>
      </label>
      {resource.create && <DashCard style={{ marginTop: 16 }}>
        <details>
          <summary style={{ cursor: 'pointer', padding: '12px 0' }}>Массовое создание из JSON</summary>
          <form onSubmit={submitCreate}>
            <p id="bulk-create-help" style={help}>Вставьте массив из 1–{max} объектов. Образец ниже показывает формат; он не содержит действующих учётных данных. Черновик не сохраняется.</p>
            <label htmlFor="bulk-create-json">Объекты для создания (JSON)</label>
            <textarea id="bulk-create-json" aria-describedby="bulk-create-help" rows={6} style={{ ...T.input, margin: '8px 0', resize: 'vertical' }} value={draft} autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setDraft(event.target.value)} />
            <div style={wrap}>
              <Button small style={touch} disabled={busy || Boolean(draft)} onClick={() => setDraft(JSON.stringify([resource.example], null, 2))}>Подставить пример</Button>
              <Button type="submit" variant="accent" small style={touch} disabled={busy || !draft.trim()}>Проверить и создать</Button>
            </div>
          </form>
        </details>
      </DashCard>}
      {problem && <p role="alert" style={{ marginTop: 12 }}>{problem}</p>}
      {canRetrySelection && <Button small style={touch} onClick={retrySelection}>Повторить получение сведений</Button>}
      <BatchResult result={result} type={type} onDismiss={() => setResult(null)} />
      <ConfirmDialog open={pending != null} title={`${confirmLabel}: ${pending?.ids?.length ?? pending?.rows?.length ?? 0}`} confirmLabel={confirmLabel}
        message={`${partial ? 'Подходящие объекты будут обработаны, даже если для остальных операция завершится ошибкой.' : 'Запрос выполняется без разрешения на частичный успех.'}${destructive && resource.deleteWarning ? ` ${resource.deleteWarning}` : ''}`}
        loading={busy} variant={destructive ? 'danger' : 'accent'} onCancel={() => setPending(null)} onConfirm={() => pending && execute(pending)} />
    </>
  )
}

export default function BulkManagementPage() {
  const auth = useAuth()
  const [params, setParams] = useSearchParams()
  const entries = Object.entries(bulkResources).filter(([, resource]) => !resource.adminOnly || auth.role === 'admin')
  const type = entries.some(([id]) => id === params.get('resource')) ? params.get('resource') : 'cams'
  const resource = bulkResources[type]
  const userId = Number(params.get('user'))
  const validUser = Number.isSafeInteger(userId) && userId > 0
  return (
    <div style={{ maxWidth: 840, margin: '0 auto' }}>
      <div style={compact}>
        <h1 style={{ fontSize: 20, margin: 0 }}>Массовые операции</h1>
        <Button to="/" small style={touch}>К устройствам</Button>
      </div>
      <DashCard style={{ ...wrap, marginTop: 16 }}>
        <SelectField label="Ресурс" value={type} options={entries.map(([value, item]) => ({ value, label: item.label }))}
          onChange={event => setParams({ resource: event.target.value })} style={{ flex: '1 1 215px', marginBottom: 0 }} />
        {resource.scoped && <form key={params.get('user') ?? ''} style={wrap} onSubmit={event => {
          event.preventDefault()
          const id = Number(new FormData(event.currentTarget).get('userId'))
          if (Number.isSafeInteger(id) && id > 0) setParams({ resource: type, user: String(id) })
        }}>
          <InputField label="ID пользователя" name="userId" type="number" min="1" step="1" defaultValue={validUser ? userId : ''} required />
          <Button type="submit" small style={touch}>Загрузить сессии</Button>
        </form>}
      </DashCard>
      {resource.scoped && !validUser ? <p style={{ ...help, marginTop: 12 }}>Укажите ID пользователя, сессиями которого хотите управлять.</p>
        : <BatchWorkspace key={`${auth.uid}:${type}:${userId}`} type={type} resource={resource} auth={auth} userId={userId} />}
    </div>
  )
}
