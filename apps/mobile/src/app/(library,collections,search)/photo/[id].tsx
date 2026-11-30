import { useLocalSearchParams } from 'expo-router'
import { Viewer } from '@/components/Viewer'

export default function PhotoScreen() {
  const { id, scope } = useLocalSearchParams<{ id: string; scope?: string }>()
  return <Viewer id={id} scopeKey={scope ?? 'library'} />
}
