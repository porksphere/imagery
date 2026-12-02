import type { ShareLink } from '@imagery/contracts'
import { Image } from 'expo-image'
import { SymbolView } from 'expo-symbols'
import { useEffect } from 'react'
import { PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { imageSource } from '@/lib/media-source'
import { homeOnly, linkActions, linkCover, linkSummary, refreshLinks, useLinks } from '@/lib/share-links'

function LinkRow({ link, last }: { link: ShareLink; last: boolean }) {
  const cover = linkCover(link)
  return (
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={() => linkActions(link)} accessibilityRole="button">
      <View style={styles.cover}>
        {cover ? (
          <Image source={imageSource(cover)} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SymbolView name="photo.on.rectangle" tintColor={PlatformColor('secondaryLabel')} size={22} style={styles.symbol} />
        )}
      </View>
      <View style={[styles.text, !last && styles.separated]}>
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1}>
            {link.name}
          </Text>
          {link.hasPassword && <SymbolView name="lock.fill" tintColor={PlatformColor('secondaryLabel')} size={12} style={styles.lock} />}
        </View>
        <Text style={styles.subtitle} numberOfLines={1}>
          {linkSummary(link)}
        </Text>
      </View>
    </Pressable>
  )
}

/**
 * Shared Links: every link the account has made, to an album or to a few photos, newest first, as
 * the web's Sharing page lists them. A row's actions share it, copy it, open its page, change what
 * it allows, make a few photos an album, or turn it off.
 */
export default function SharedLinks() {
  const links = useLinks()
  useEffect(() => {
    void refreshLinks()
  }, [])
  return (
    <ScrollView style={styles.root} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      {links?.length === 0 && (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No Shared Links</Text>
          <Text style={styles.emptyText}>Share an album or selected photos by link, and anyone you send it to can see them, with no account.</Text>
        </View>
      )}
      {links && links.length > 0 && (
        <View style={styles.group}>
          {links.map((link, i) => (
            <LinkRow key={link.id} link={link} last={i === links.length - 1} />
          ))}
        </View>
      )}
      {links?.some(homeOnly) && (
        <Text style={styles.footer}>
          These links work only on your home network. An admin can set the server's public address in the web app's Settings.
        </Text>
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemGroupedBackground') },
  content: { padding: 16, paddingBottom: 40 },
  group: { borderRadius: 26, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: PlatformColor('secondarySystemGroupedBackground') },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, gap: 12 },
  pressed: { backgroundColor: PlatformColor('systemFill') },
  cover: {
    width: 52,
    height: 52,
    borderRadius: 8,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: PlatformColor('tertiarySystemFill'),
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 10,
  },
  symbol: { width: 22, height: 22 },
  text: { flex: 1, alignSelf: 'stretch', justifyContent: 'center', paddingRight: 16, gap: 2 },
  separated: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PlatformColor('separator') },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 17, color: PlatformColor('label'), flexShrink: 1 },
  lock: { width: 12, height: 12 },
  subtitle: { fontSize: 13, color: PlatformColor('secondaryLabel') },
  footer: { fontSize: 13, color: PlatformColor('secondaryLabel'), marginHorizontal: 16, marginTop: 8, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 6, marginTop: 80, paddingHorizontal: 24 },
  emptyTitle: { fontSize: 20, fontWeight: '700', color: PlatformColor('label') },
  emptyText: { fontSize: 15, color: PlatformColor('secondaryLabel'), textAlign: 'center' },
})
