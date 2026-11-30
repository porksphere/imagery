import { Stack, useLocalSearchParams } from 'expo-router'
import { PhotoGrid } from '@/components/PhotoGrid'
import { scopeFromKey } from '@/lib/library'

export default function AlbumScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>()
  return (
    <>
      <Stack.Screen options={{ title: title ?? '' }} />
      <PhotoGrid scope={scopeFromKey(id)} />
    </>
  )
}
