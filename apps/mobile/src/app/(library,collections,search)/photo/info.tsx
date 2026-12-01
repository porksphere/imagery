import { useLocalSearchParams } from 'expo-router'
import { InfoPanel } from '@/components/InfoPanel'

export default function PhotoInfoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <InfoPanel id={id} />
}
