import { useEffect, useState } from 'react'
import { acceptInvitation, declineInvitation, listPendingInvitations } from '../api/invitations'
import { describeApiError } from '../api/client'
import { DEFAULT_LIMIT } from '../api/pagination'
import { useRecoveryRetry } from '../hooks/useRecoveryRetry'
import { useToast } from '../context/ToastContext'
import { refreshDeviceAccess } from '../utils/dashboardRefresh'
import DashCard from './DashCard'
import Button from './Button'
import ConfirmDialog from './ConfirmDialog'
import Pagination from './Pagination'

const labels = new Map([['cams', 'Камера'], ['switches', 'Выключатель'], ['connections', 'Соединение']])

export default function PendingInvitations({ uid, refreshKey }) {
  const toast = useToast()
  const [page, setPage] = useState({ offset: 0, limit: DEFAULT_LIMIT })
  const [result, setResult] = useState(null)
  const [revision, setRevision] = useState(0)
  const [target, setTarget] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (uid == null) return
    let active = true
    listPendingInvitations(page).then(data => {
      if (!active) return
      if (page.offset >= data.total && page.offset > 0) {
        setPage({ ...page, offset: Math.max(0, Math.ceil(data.total / page.limit) - 1) * page.limit })
      } else setResult({ uid, page, data })
    }).catch(error => {
      if (!active) return
      if (error?.httpStatus === 404 || error?.httpStatus === 405) setResult(null)
      else setResult({ uid, page, error: describeApiError(error) })
    })
    return () => { active = false }
  }, [uid, page, revision, refreshKey])

  async function decide(invitation, accept) {
    if (saving) return
    setSaving(true)
    try {
      await (accept ? acceptInvitation(invitation.id) : declineInvitation(invitation.id))
      toast.success(accept ? 'Приглашение принято' : 'Приглашение отклонено')
      refreshDeviceAccess(uid)
      setResult(current => current?.uid === uid && current.data ? {
        ...current, data: { ...current.data, total: current.data.total - 1, items: current.data.items.filter(item => item.id !== invitation.id) },
      } : current)
    } catch (error) {
      toast.error(describeApiError(error))
      setRevision(value => value + 1)
    } finally {
      setSaving(false)
      setTarget(null)
    }
  }

  const current = result?.uid === uid ? result : null
  useRecoveryRetry(current?.error && !saving, () => setRevision(value => value + 1))
  if (current?.error) return (
    <DashCard style={{ marginBottom: 24 }}>
      <h2 style={{ fontSize: '1.125rem', marginBottom: 12 }}>Ожидающие приглашения</h2>
      <p role="alert">Не удалось загрузить приглашения: {current.error}</p>
      <Button small onClick={() => setRevision(value => value + 1)}>Повторить</Button>
    </DashCard>
  )
  if (!current?.data?.total) return null

  return (
    <DashCard style={{ marginBottom: 24 }}>
      <h2 style={{ fontSize: '1.125rem', marginBottom: 12 }}>Ожидающие приглашения</h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }}>
        {current.data.items.map(invitation => (
          <li key={invitation.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span>{labels.get(invitation.device_type) ?? 'Устройство'} #{invitation.device_id} · от пользователя #{invitation.invited_by}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <Button small disabled={saving || current.page !== page} onClick={() => invitation.device_type === 'connections'
                ? setTarget({ invitation, accept: true }) : decide(invitation, true)}>Принять</Button>
              <Button small disabled={saving || current.page !== page} onClick={() => setTarget({ invitation, accept: false })}>Отклонить</Button>
            </div>
          </li>
        ))}
      </ul>
      <Pagination offset={page.offset} limit={page.limit} total={current.data.total}
        onChange={patch => setPage(currentPage => ({ ...currentPage, ...patch }))} />
      <ConfirmDialog open={Boolean(target)} title={target?.accept ? 'Принять приглашение на соединение?' : 'Отклонить приглашение?'}
        message={target?.accept ? 'Прежние приглашения на отдельные устройства этого соединения будут удалены и не восстановятся, если доступ отзовут.' : 'Приглашение будет удалено.'}
        confirmLabel={target?.accept ? 'Принять' : 'Отклонить'} onCancel={() => setTarget(null)}
        onConfirm={() => decide(target.invitation, target.accept)} loading={saving} />
    </DashCard>
  )
}
