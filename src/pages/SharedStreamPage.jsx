import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import VideoStreamUniversal from '../components/cams/VideoStreamUniversal'
import PTZControl from '../components/cams/PTZControl'
import DashCard from '../components/DashCard'
import { useIsMobile } from '../hooks/useIsMobile'
import SharedPageLayout from './SharedPageLayout'

export default function SharedStreamPage() {
  const { camId } = useParams()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')
  const isMobile = useIsMobile()
  const [ptzUnsupported, setPtzUnsupported] = useState(false)

  if (!token) return <SharedPageLayout />

  return (
    <SharedPageLayout maxWidth={900}>
      <VideoStreamUniversal camId={camId} authToken={token} publicShare>
        {!isMobile && <PTZControl camId={camId} authToken={token} onUnsupported={() => setPtzUnsupported(true)} />}
      </VideoStreamUniversal>
      {isMobile && !ptzUnsupported && (
        <DashCard>
          <PTZControl camId={camId} authToken={token} onUnsupported={() => setPtzUnsupported(true)} />
        </DashCard>
      )}
    </SharedPageLayout>
  )
}
