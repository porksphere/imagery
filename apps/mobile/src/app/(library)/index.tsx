import { useFocusEffect } from 'expo-router'
import { useCallback } from 'react'
import { note } from '@/lib/diagnostics'
import { AccessGate } from '@/components/AccessGate'
import { PhotoGrid } from '@/components/PhotoGrid'

export default function Library() {
  useFocusEffect(
    useCallback(() => {
      note('focus Library tab')
      return () => note('blur Library tab')
    }, []),
  )
  return (
    <AccessGate>
      <PhotoGrid scope={{ kind: 'library' }} title="Library" />
    </AccessGate>
  )
}
