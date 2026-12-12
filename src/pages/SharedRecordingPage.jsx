import { useParams, useSearchParams } from 'react-router'
import { recordingFileUrlWithToken } from '../api/cams'
import RecordingVideo from '../components/cams/RecordingVideo'
import SharedPageLayout from './SharedPageLayout'

export default function SharedRecordingPage() {
  const { camId } = useParams()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token')
  const filename = searchParams.get('filename')
  // Legacy frontend links stored the file path identifier under `filename`.
  const recordingId = searchParams.get('recording') || filename

  if (!token || !recordingId) return <SharedPageLayout />

  return (
    <SharedPageLayout maxWidth={900}>
      <h2 style={{ fontSize: 16, overflowWrap: 'anywhere' }}>{filename ?? recordingId}</h2>
      <RecordingVideo key={JSON.stringify([camId, recordingId, token])} getSrc={base => recordingFileUrlWithToken(camId, recordingId, token, base)} errorMessage="Не удалось воспроизвести запись. Проверьте подключение и срок действия ссылки." />
    </SharedPageLayout>
  )
}
