import { router, useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native'
import { serverClient } from '@/core/account'
import { joinOrLook } from '@/lib/join-link'
import { addLink, parseLink } from '@/lib/joined-links'
import { openOwnLink, ownLinkByToken } from '@/lib/share-links'

/**
 * `imagery://link?url=…`, from a link's page in Safari: signed in to a server, offers to join its
 * album there; otherwise, or to look without joining, keeps the link and opens its album here. A
 * link the signed-in account made opens the album itself.
 */
export default function OpenLink() {
  const { url } = useLocalSearchParams<{ url?: string }>()
  useEffect(() => {
    if (!url) {
      router.back()
      return
    }
    const look = () =>
      void addLink(url).then(
        (added) => {
          if ('own' in added) openOwnLink(added.own, 'replace')
          else router.replace({ pathname: '/shared/[token]', params: { token: added.token } })
        },
        (error: unknown) => {
          Alert.alert("Couldn't Open the Link", error instanceof Error ? error.message : String(error))
          router.back()
        },
      )
    const parsed = parseLink(url)
    if (!parsed || !serverClient()) return look()
    void ownLinkByToken(parsed.token)
      .catch(() => null)
      .then((own) => (own ? look() : joinOrLook(`${parsed.base}/s/${parsed.token}`, look, () => router.back())))
  }, [url])
  return (
    <View style={styles.center}>
      <ActivityIndicator />
    </View>
  )
}

const styles = StyleSheet.create({ center: { flex: 1, alignItems: 'center', justifyContent: 'center' } })
