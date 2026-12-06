import { useLocalSearchParams } from 'expo-router'
import { Editor } from '@/components/Editor'

export default function EditScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <Editor id={id} />
}
