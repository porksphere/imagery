import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native'
import { addLink } from '@/lib/joined-links'
import { openOwnLink } from '@/lib/share-links'

/**
 * `imagery://link?url=…`, from a link's page in Safari: keeps the link and opens its album here, or
 * opens the album itself when the link is one the signed-in account made.
 */
export default function OpenLink() {
  const { url } = useLocalSearchParams<{ url?: string }>()
  useEffect(() => {
    if (!url) {
      router.back()
      return
    }
    addLink(url).then(
      (added) => {
        if ('own' in added) openOwnLink(added.own, 'replace')
        else router.replace({ pathname: '/shared/[token]', params: { token: added.token } })
      },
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
