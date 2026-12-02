import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native'
import { addLink } from '@/lib/joined-links'

/** `imagery://link?url=…`, from a link's page in Safari: keeps the link and opens its album here. */
export default function OpenLink() {
  const { url } = useLocalSearchParams<{ url?: string }>()
  useEffect(() => {
    if (!url) {
      router.back()
      return
    }
    addLink(url).then(
      (token) => router.replace({ pathname: '/shared/[token]', params: { token } }),
      (error: unknown) => {
        Alert.alert("Couldn't Open the Link", error instanceof Error ? error.message : String(error))
        router.back()
      },
    )
  }, [url])
  return (
    <View style={styles.center}>
      <ActivityIndicator />
    </View>
  )
}

const styles = StyleSheet.create({ center: { flex: 1, alignItems: 'center', justifyContent: 'center' } })
