import { AccessGate } from '@/components/AccessGate'
import { PhotoGrid } from '@/components/PhotoGrid'

export default function Library() {
  return (
    <AccessGate>
      <PhotoGrid scope={{ kind: 'library' }} title="Library" />
    </AccessGate>
  )
}
