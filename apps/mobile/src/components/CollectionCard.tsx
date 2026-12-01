import { Image } from 'expo-image'
import { imageSource } from '@/lib/media-source'
import { SymbolView, type SFSymbol } from 'expo-symbols'
import { useEffect, useState } from 'react'
import { PixelRatio, PlatformColor, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native'
import { ImageryMedia } from '../../modules/imagery-media'

/** Photos' pinned cards: the newest picture, rounded with continuous corners, its name over it. */
export function PinnedCard({ title, cover, badge, size, onPress }: {
  title: string
  cover: string | undefined
  badge?: SFSymbol
  size: number
  onPress: () => void
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title}>
      <View style={[styles.card, { width: size, height: size }]}>
        {cover ? <Image source={imageSource(cover)} style={StyleSheet.absoluteFill} contentFit="cover" /> : null}
        {badge && <SymbolView name={badge} tintColor="white" size={22} style={styles.badge} />}
        <Text style={styles.overlayTitle} numberOfLines={2}>
          {title}
        </Text>
      </View>
    </Pressable>
  )
}

/** The Map's card, as Photos' Places card: a map of where the newest photo was taken, its name over it. */
export function MapCard({ latitude, longitude, size, onPress }: { latitude: number; longitude: number; size: number; onPress: () => void }) {
  const dark = useColorScheme() === 'dark'
  const key = `${latitude.toFixed(2)},${longitude.toFixed(2)},${Math.round(size)},${dark}`
  const [snapshot, setSnapshot] = useState<{ key: string; uri: string | null } | null>(null)
  useEffect(() => {
    let live = true
    void ImageryMedia?.mapSnapshot?.(latitude, longitude, size, size, PixelRatio.get(), dark, 40_000)
      .catch(() => null)
      .then((uri) => live && setSnapshot({ key, uri: uri ?? null }))
    return () => {
      live = false
    }
  }, [key, latitude, longitude, size, dark])
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Map">
      <View style={[styles.card, { width: size, height: size }]}>
        {snapshot?.key === key && snapshot.uri ? (
          <Image source={{ uri: snapshot.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SymbolView name="map" tintColor={PlatformColor('tertiaryLabel')} size={40} style={styles.empty} />
        )}
        <Text style={styles.overlayTitle} numberOfLines={1}>
          Map
        </Text>
      </View>
    </Pressable>
  )
}

/** Album cards: the picture, then the album's name and how many it holds beneath. */
export function AlbumCard({ title, count, cover, size, onPress }: {
  title: string
  count: number
  cover: string | undefined
  size: number
  onPress: () => void
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title} style={{ width: size }}>
      <View style={[styles.card, { width: size, height: size }]}>
        {cover ? (
          <Image source={imageSource(cover)} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SymbolView name="photo.on.rectangle" tintColor={PlatformColor('tertiaryLabel')} size={40} style={styles.empty} />
        )}
      </View>
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      <Text style={styles.count}>{count.toLocaleString()}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: PlatformColor('secondarySystemBackground'),
    justifyContent: 'flex-end',
  },
  badge: { position: 'absolute', top: 10, right: 10, width: 22, height: 22 },
  overlayTitle: {
    color: 'white',
    fontSize: 17,
    fontWeight: '600',
    padding: 12,
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowRadius: 6,
  },
  empty: { alignSelf: 'center', marginBottom: 'auto', marginTop: 'auto', width: 40, height: 40 },
  title: { marginTop: 6, fontSize: 15, fontWeight: '500', color: PlatformColor('label') },
  count: { fontSize: 15, color: PlatformColor('secondaryLabel') },
})
