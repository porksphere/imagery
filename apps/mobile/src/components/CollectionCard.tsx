import { Image } from 'expo-image'
import { imageSource } from '@/lib/media-source'
import { SymbolView, type SFSymbol } from 'expo-symbols'
import { useEffect, useState } from 'react'
import { PixelRatio, PlatformColor, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native'
import { ImageryMedia } from '../../modules/imagery-media'

/**
 * A card's name over its picture, as Photos draws it: small and white at the bottom-left, over a
 * shade that darkens the picture's lower part, so it reads on a white screenshot as on a dark photo.
 */
function CardTitle({ title, subtitle, lines = 2 }: { title: string; subtitle?: string; lines?: number }) {
  return (
    <>
      <View style={styles.shade} pointerEvents="none" />
      <Text style={[styles.overlayTitle, subtitle !== undefined && styles.overSubtitle]} numberOfLines={subtitle !== undefined ? 1 : lines}>
        {title}
      </Text>
      {subtitle !== undefined && (
        <Text style={styles.overlaySubtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      )}
    </>
  )
}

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
        {badge && <SymbolView name={badge} tintColor="white" size={16} style={styles.badge} />}
        <CardTitle title={title} />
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
          <SymbolView name="map" tintColor={PlatformColor('tertiaryLabel')} size={32} style={styles.empty} />
        )}
        <CardTitle title="Map" lines={1} />
      </View>
    </Pressable>
  )
}

/** Album cards, as Photos' Albums row has them: the picture with the album's name over it, as the pinned cards do. */
export function AlbumCard({ title, subtitle, cover, badge, empty = 'photo.on.rectangle', size, onPress }: {
  title: string
  /** Under the name: whose it is, on an album someone shared. */
  subtitle?: string
  cover: string | undefined
  badge?: SFSymbol
  /** What stands in the middle of a card with no picture. */
  empty?: SFSymbol
  size: number
  onPress: () => void
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}>
      <View style={[styles.card, { width: size, height: size }]}>
        {cover ? (
          <Image source={imageSource(cover)} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SymbolView name={empty} tintColor={PlatformColor('tertiaryLabel')} size={32} style={styles.empty} />
        )}
        {badge && <SymbolView name={badge} tintColor="white" size={16} style={styles.badge} />}
        <CardTitle title={title} subtitle={subtitle} />
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: PlatformColor('secondarySystemBackground'),
    justifyContent: 'flex-end',
  },
  shade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    top: '35%',
    backgroundImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.6))',
  },
  badge: { position: 'absolute', top: 8, right: 8, width: 16, height: 16 },
  overlayTitle: {
    color: 'white',
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 10,
    paddingBottom: 9,
  },
  overSubtitle: { paddingBottom: 0 },
  overlaySubtitle: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 12,
    paddingHorizontal: 10,
    paddingBottom: 9,
  },
  empty: { position: 'absolute', alignSelf: 'center', top: '50%', marginTop: -16, width: 32, height: 32 },
})
