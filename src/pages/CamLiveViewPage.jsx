import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { getCam, isUfanetCamera } from '../api/cams'
import { canManageDevice, describeDeviceError } from '../utils/deviceAccess'
import { useToast } from '../context/ToastContext'
import { useAuth } from '../context/AuthContext'
import Button from '../components/Button'
import DashCard from '../components/DashCard'
import VideoStreamUniversal from '../components/cams/VideoStreamUniversal'
import PTZControl from '../components/cams/PTZControl'
import ShareLinkDialog from '../components/cams/ShareLinkDialog'
import { useIsMobile } from '../hooks/useIsMobile'
import { useDetailRead } from '../hooks/useDetailRead'
import PageLoader from '../components/PageLoader'

export default function CamLiveViewPage() {
  const { id } = useParams()
  const { uid, role } = useAuth()
  return <CamLiveView key={JSON.stringify([uid, id])} id={id} uid={uid} role={role} />
}

function CamLiveView({ id, uid, role }) {
  const toast = useToast()
  const navigate = useNavigate()
  const isMobile = useIsMobile()

  const [cam, setCam] = useState(null)
  const [sharing, setSharing] = useState(false)
  const [ptzUnsupported, setPtzUnsupported] = useState(false)

  const { gate, retry } = useDetailRead(uid, id, getCam, setCam, error => {
    toast.error(describeDeviceError(error, 'Камера не найдена или доступ к ней закрыт.'))
    navigate('/#cams')
  })

  if (gate.busy) return <PageLoader gate={gate} onRetry={retry} />
  if (!cam || String(cam.id) !== String(id)) return null
  const canShare = canManageDevice(cam, uid, role)
  const isUfanet = isUfanetCamera(cam)
  const hasPtz = !!cam.control_protocol && !ptzUnsupported

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          marginBottom: 24,
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <h1 style={{ fontSize: 20, wordBreak: 'break-all' }}>
          {cam.name || (cam.address && !isUfanet ? `${cam.address}:${cam.port}${cam.path || ''}` : `Камера #${cam.id}`)}
        </h1>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {canShare && <Button onClick={() => setSharing(true)}>Поделиться</Button>}
          <Button to={`/cams/${cam.id}/recordings`}>Архив записей</Button>
          <Button onClick={() => navigate(`/cams/${cam.id}`)}>← к камере</Button>
        </div>
      </div>

      <div style={{ display: 'grid', gap: 24 }}>
        <VideoStreamUniversal camId={cam.id}>
          {!isMobile && hasPtz && <PTZControl camId={cam.id} onUnsupported={() => setPtzUnsupported(true)} />}
        </VideoStreamUniversal>
        {isMobile && hasPtz && (
          <DashCard>
            <PTZControl camId={cam.id} onUnsupported={() => setPtzUnsupported(true)} />
          </DashCard>
        )}
      </div>

      {canShare && <ShareLinkDialog open={sharing} camId={cam.id} deviceType="cams" type="stream" onClose={() => setSharing(false)} />}
    </div>
  )
}
