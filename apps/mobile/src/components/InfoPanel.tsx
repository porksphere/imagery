import { Image } from 'expo-image'
import * as Linking from 'expo-linking'
import { SymbolView } from 'expo-symbols'
import { useEffect, useState } from 'react'
import { PixelRatio, PlatformColor, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native'
import { useAssetDetails, usePlace } from '@/lib/asset-details'
import { findAsset, isRemote } from '@/lib/library'
import { type AssetDetails, ImageryMedia } from '../../modules/imagery-media'

const MAP_HEIGHT = 170

function dateLine(created: number | null | undefined): string {
  if (!created) return ''
  const date = new Date(created)
  const day = date.toLocaleDateString(undefined, { weekday: 'long' })
  const full = date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `${day} • ${full} • ${time}`
}

function bytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

/** "Apple iPhone 15 Pro", as Photos names the camera; the model often carries the make already. */
function cameraName(d: AssetDetails): string | null {
  if (!d.model) return d.make ?? null
  return d.make && !d.model.startsWith(d.make) ? `${d.make} ${d.model}` : d.model
}

/** "Main Camera — 24 mm ƒ1.78": which of an iPhone's cameras, by its 35mm-equivalent focal length. */
function lensLine(d: AssetDetails): string | null {
  const focal = d.focalLength35 ?? d.focalLength
  if (!d.lens && !focal) return null
  const front = d.lens?.toLowerCase().includes('front')
  const which = front
    ? 'Front Camera'
    : d.focalLength35 === undefined
      ? null
      : d.focalLength35 <= 16
        ? 'Ultra Wide Camera'
        : d.focalLength35 <= 35
          ? 'Main Camera'
          : 'Telephoto Camera'
  const optics = [focal ? `${Math.round(focal)} mm` : null, d.aperture ? `ƒ${d.aperture.toFixed(2).replace(/0$/, '')}` : null]
    .filter(Boolean)
    .join(' ')
  return [which ?? d.lens ?? null, optics || null].filter(Boolean).join(' — ')
}

function exposureTime(seconds: number): string {
  return seconds >= 1 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s` : `1/${Math.round(1 / seconds)} s`
}

function MapCard({ latitude, longitude, place }: { latitude: number; longitude: number; place: string | null }) {
  const dark = useColorScheme() === 'dark'
  const [width, setWidth] = useState(0)
  const [uri, setUri] = useState<{ key: string; uri: string | null } | null>(null)
  const key = `${latitude},${longitude},${width},${dark}`
  useEffect(() => {
    if (width === 0) return
    let live = true
    void ImageryMedia?.mapSnapshot?.(latitude, longitude, width, MAP_HEIGHT, PixelRatio.get(), dark)
      .catch(() => null)
      .then((u) => live && setUri({ key, uri: u ?? null }))
    return () => {
      live = false
    }
  }, [key, latitude, longitude, width, dark])
  const open = () => {
    const label = place ? `&q=${encodeURIComponent(place)}` : ''
    void Linking.openURL(`maps://?ll=${latitude},${longitude}${label}`)
  }
  return (
    <Pressable onPress={open} style={styles.card} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      <View style={styles.map}>
        {uri?.key === key && uri.uri && <Image source={{ uri: uri.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />}
      </View>
      <View style={styles.row}>
        <SymbolView name="mappin.and.ellipse" tintColor={PlatformColor('secondaryLabel')} size={15} />
        <Text style={styles.place}>{place ?? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`}</Text>
      </View>
    </Pressable>
  )
}

/**
 * Photos' info panel, in a sheet over the viewer: when it was taken, the camera and lens with the
 * exposure, the file, and a map of where. A photo only on the server shows what its feed carries.
 */
export function InfoPanel({ id }: { id: string }) {
  const asset = findAsset(id)
  const local = !isRemote(id)
  const d = useAssetDetails(id, true)
  const place = usePlace(d)
  const width = d?.width ?? asset?.width ?? 0
  const height = d?.height ?? asset?.height ?? 0
  const camera = d ? cameraName(d) : null
  const lens = d ? lensLine(d) : null
  const facts = [
    width && height ? `${Math.max(1, Math.round((width * height) / 1e6))} MP` : null,
    width && height ? `${width} × ${height}` : null,
    d?.size ? bytes(d.size) : null,
  ].filter(Boolean)
  const exposure = d
    ? [
        d.iso ? `ISO ${Math.round(d.iso)}` : null,
        d.focalLength35 ?? d.focalLength ? `${Math.round((d.focalLength35 ?? d.focalLength)!)} mm` : null,
        d.exposureBias !== undefined ? `${Number(d.exposureBias.toFixed(1))} ev` : null,
        d.aperture ? `ƒ${d.aperture.toFixed(2).replace(/0$/, '')}` : null,
        d.exposure ? exposureTime(d.exposure) : null,
      ].filter((v): v is string => v !== null)
    : []
  const kind = (d?.video ?? asset?.video) ? 'Video' : (d?.live ?? asset?.live) ? 'Live Photo' : 'Photo'

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.date}>{dateLine(d?.created ?? asset?.created)}</Text>
      <View style={styles.card}>
        <View style={styles.header}>
          <Text style={styles.title}>{camera ?? (local ? kind : 'On your server')}</Text>
          {d?.format && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{d.format}</Text>
            </View>
          )}
        </View>
        {d?.filename && <Text style={styles.secondary}>{d.filename}</Text>}
        {lens && <Text style={styles.body}>{lens}</Text>}
        {facts.length > 0 && <Text style={styles.body}>{facts.join(' • ')}</Text>}
        {exposure.length > 0 && (
          <View style={styles.exposure}>
            {exposure.map((value, i) => (
              <Text key={value} style={[styles.cell, i > 0 && styles.divided]}>
                {value}
              </Text>
            ))}
          </View>
        )}
      </View>
      {d?.latitude !== undefined && d.longitude !== undefined && (
        <MapCard latitude={d.latitude} longitude={d.longitude} place={place} />
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingTop: 24, gap: 12 },
  date: { color: PlatformColor('label'), fontSize: 17, fontWeight: '600', marginBottom: 4 },
  card: { backgroundColor: PlatformColor('tertiarySystemFill'), borderRadius: 16, overflow: 'hidden', gap: 6, paddingBottom: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingTop: 12 },
  title: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600', flexShrink: 1 },
  badge: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: PlatformColor('quaternarySystemFill') },
  badgeText: { color: PlatformColor('secondaryLabel'), fontSize: 11, fontWeight: '600' },
  secondary: { color: PlatformColor('secondaryLabel'), fontSize: 13, paddingHorizontal: 14 },
  body: { color: PlatformColor('label'), fontSize: 15, paddingHorizontal: 14 },
  exposure: {
    flexDirection: 'row',
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PlatformColor('separator'),
    paddingTop: 10,
  },
  cell: { flex: 1, textAlign: 'center', color: PlatformColor('secondaryLabel'), fontSize: 13 },
  divided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: PlatformColor('separator') },
  map: { height: MAP_HEIGHT, backgroundColor: PlatformColor('quaternarySystemFill') },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingTop: 4 },
  place: { color: PlatformColor('label'), fontSize: 15, flexShrink: 1 },
})
