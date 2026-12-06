import { Image } from 'expo-image'
import * as Linking from 'expo-linking'
import { type SFSymbol, SymbolView } from 'expo-symbols'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PixelRatio, PlatformColor, Pressable, StyleSheet, Text, TextInput, useColorScheme, View } from 'react-native'
import { useAccount } from '@/core/account'
import { placeLine } from '@imagery/places'
import { setCaption } from '@/lib/actions'
import { type Storage, useAssetDetails, useCaption, usePhotoPlace, useServerCamera, useServerPlace, useStorage } from '@/lib/asset-details'
import { backUp, downloadToIPhone, removeFromIPhone } from '@/lib/back-up'
import { saveToLibrary } from '@/lib/server-albums'
import { findAsset, isRemote } from '@/lib/library'
import { type AssetDetails, ImageryMedia } from '../../modules/imagery-media'

const MAP_HEIGHT = 170

function dateLine(created: number | null | undefined): string {
  if (!created) return ''
  const date = new Date(created)
  const day = date.toLocaleDateString(undefined, { weekday: 'long' })
  const full = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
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

/** "Wide Camera — 26 mm ƒ1.6": which of an iPhone's cameras, by its 35mm-equivalent focal length
 *  and the lens's own name, as Photos names it. */
function lensLine(d: AssetDetails): string | null {
  const focal = d.focalLength35 ?? d.focalLength
  if (!d.lens && !focal) return null
  const lens = d.lens?.toLowerCase() ?? ''
  const which = lens.includes('front')
    ? 'Front Camera'
    : d.focalLength35 === undefined
      ? null
      : d.focalLength35 <= 16
        ? 'Ultra Wide Camera'
        : d.focalLength35 <= 35
          ? lens.includes('wide')
            ? 'Wide Camera'
            : 'Main Camera'
          : 'Telephoto Camera'
  const optics = [focal ? `${Math.round(focal)} mm` : null, d.aperture ? aperture(d.aperture) : null].filter(Boolean).join(' ')
  return [which ?? d.lens ?? null, optics || null].filter(Boolean).join(' — ')
}

function aperture(value: number): string {
  return `ƒ${value.toFixed(2).replace(/0$/, '')}`
}

/** Where the photo is kept and where its backup stands, with what can be done about it. */
function storageLine(storage: Storage): {
  symbol: SFSymbol
  text: string
  action?: { label: string; run: 'backup' | 'remove' | 'download' | 'save' }
  note?: string
} {
  if (storage.theirs) {
    const text = storage.theirs.partner
      ? `From ${storage.theirs.partner}’s Library`
      : storage.theirs.addedBy
        ? `Added by ${storage.theirs.addedBy}`
        : 'Shared with you'
    return storage.theirs.saved
      ? { symbol: 'person.2', text, note: 'In your library' }
      : { symbol: 'person.2', text, action: { label: 'Save to Library', run: 'save' } }
  }
  if (!storage.local) {
    return { symbol: 'icloud', text: storage.edited ? 'On your server only • Edited' : 'On your server only', action: { label: 'Download', run: 'download' } }
  }
  if (storage.backed) return { symbol: 'checkmark.icloud', text: 'Backed up', action: { label: 'Remove from iPhone', run: 'remove' } }
  switch (storage.backup) {
    case 'uploading':
      return { symbol: 'icloud.and.arrow.up', text: 'Backing up…' }
    case 'queued':
      return { symbol: 'icloud.and.arrow.up', text: 'Waiting to back up' }
    case 'failed':
      return { symbol: 'exclamationmark.icloud', text: 'Couldn’t back up', action: { label: 'Try Again', run: 'backup' } }
    default:
      return { symbol: 'icloud.slash', text: 'Not backed up', action: { label: 'Back Up', run: 'backup' } }
  }
}

function StorageRow({ id }: { id: string }) {
  const storage = useStorage(id)
  const line = storageLine(storage)
  const run = () => {
    if (line.action?.run === 'backup') backUp([id])
    else if (line.action?.run === 'remove') void removeFromIPhone([id])
    else if (line.action?.run === 'download') void downloadToIPhone([id])
    else if (line.action?.run === 'save') void saveToLibrary([id])
  }
  return (
    <View style={[styles.section, styles.divided, styles.header]}>
      <View style={styles.storage}>
        <SymbolView name={line.symbol} tintColor={PlatformColor('secondaryLabel')} size={17} />
        <Text style={styles.storageText}>{line.text}</Text>
      </View>
      {line.action && (
        <Pressable onPress={run} accessibilityRole="button" accessibilityHint={line.action.run === 'download' ? 'Saves it to this iPhone' : undefined} style={styles.actionButton}>
          <Text style={styles.action}>{line.action.label}</Text>
        </Pressable>
      )}
      {line.note && <Text style={styles.storageText}>{line.note}</Text>}
    </View>
  )
}

/**
 * Photos' caption, at the top of the panel: typed for a photo of the account's own that the server
 * has, and only read on someone else's. A photo the server doesn't have has none: PhotoKit keeps
 * Photos' own captions to itself.
 */
function Caption({ id }: { id: string }) {
  const caption = useCaption(id)
  if (!caption || (!caption.editable && !caption.text)) return null
  if (!caption.editable) {
    return (
      <View style={[styles.section, styles.capped]}>
        <Text style={styles.title}>{caption.text}</Text>
      </View>
    )
  }
  return <CaptionField key={caption.assetId} assetId={caption.assetId} text={caption.text} />
}

function CaptionField({ assetId, text }: { assetId: string; text: string }) {
  const [draft, setDraft] = useState(text)
  const [known, setKnown] = useState(text)
  const [typing, setTyping] = useState(false)
  // A caption changed elsewhere shows here, unless one is being typed.
  if (known !== text) {
    setKnown(text)
    if (!typing) setDraft(text)
  }
  // What the field holds and what the server was last told. The panel can go with the field still
  // in use (a tap on the photo), with a blur or without one: either way the caption is kept once.
  const latest = useRef({ draft, kept: text })
  useEffect(() => {
    latest.current.draft = draft
  }, [draft])
  useEffect(() => {
    latest.current.kept = text
  }, [text])
  const keep = useCallback(() => {
    const { draft: now, kept } = latest.current
    if (now.trim() === kept.trim()) return
    latest.current.kept = now
    void setCaption(assetId, now, kept)
  }, [assetId])
  useEffect(() => keep, [keep])
  return (
    <TextInput
      style={[styles.caption, styles.capped]}
      placeholder="Add a Caption"
      placeholderTextColor={PlatformColor('placeholderText')}
      value={draft}
      onChangeText={setDraft}
      onFocus={() => setTyping(true)}
      onBlur={() => {
        setTyping(false)
        keep()
      }}
      multiline
      scrollEnabled={false}
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      maxLength={4000}
    />
  )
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
    <Pressable onPress={open} style={styles.mapCard} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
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
 * Photos' info panel, under the photo slid up into the top half (the viewer scrolls it, with the
 * photo, as one page): when it was taken and the file's name;
 * the camera, with the file's format and a mark for a portrait; the lens, megapixels, size and
 * file size, and a row of the exposure; then a map of where it was taken. All of it is read from
 * the photo on the iPhone; one only on the server shows what its feed carries.
 */
export function InfoPanel({ id }: { id: string }) {
  const account = useAccount()
  const asset = findAsset(id)
  const local = !isRemote(id)
  const d = useAssetDetails(id, true)
  // PhotoKit says where a photo on this iPhone was taken; the server's feed, where one only there was.
  const serverPlace = useServerPlace(id)
  const where = d?.latitude !== undefined && d.longitude !== undefined ? { latitude: d.latitude, longitude: d.longitude } : serverPlace
  const found = usePhotoPlace(id, where)
  const place = found ? placeLine(found) : null
  const width = d?.width ?? asset?.width ?? 0
  const height = d?.height ?? asset?.height ?? 0
  const serverCamera = useServerCamera(id)
  const camera = d ? cameraName(d) : serverCamera
  const lens = d ? lensLine(d) : null
  const facts = [
    width && height ? `${Math.max(1, Math.round((width * height) / 1e6))} MP` : null,
    width && height ? `${width} × ${height}` : null,
    d?.size ? bytes(d.size) : null,
  ].filter(Boolean)
  const focal = d?.focalLength35 ?? d?.focalLength
  const exposure = d
    ? [
        d.iso ? `ISO ${Math.round(d.iso)}` : null,
        focal ? `${Math.round(focal)} mm` : null,
        d.exposureBias !== undefined ? `${Number(d.exposureBias.toFixed(1))} ev` : null,
        d.aperture ? aperture(d.aperture) : null,
        d.exposure ? exposureTime(d.exposure) : null,
      ].filter((v): v is string => v !== null)
    : []
  const kind = (d?.video ?? asset?.video) ? 'Video' : (d?.live ?? asset?.live) ? 'Live Photo' : 'Photo'
  const name = d?.filename?.replace(/\.[^.]+$/, '')

  return (
    <View style={styles.content}>
      <View style={styles.card}>
        {account && <Caption id={id} />}
        <View style={styles.section}>
          <Text style={styles.title}>{dateLine(d?.created ?? asset?.created)}</Text>
          {name ? <Text style={styles.secondary}>{name}</Text> : null}
        </View>
        {account && <StorageRow id={id} />}
        {(camera || d?.format) && (
          <View style={[styles.section, styles.divided, styles.header]}>
            <Text style={styles.title}>{camera ?? kind}</Text>
            <View style={styles.marks}>
              {d?.format && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{d.format}</Text>
                </View>
              )}
              {d?.portrait && (
                <View style={styles.round}>
                  <SymbolView name="f.cursive" tintColor={PlatformColor('label')} size={13} />
                </View>
              )}
            </View>
          </View>
        )}
        {(lens || facts.length > 0) && (
          <View style={[styles.section, styles.divided]}>
            {lens && <Text style={styles.detail}>{lens}</Text>}
            {facts.length > 0 && <Text style={styles.detail}>{facts.join(' • ')}</Text>}
          </View>
        )}
        {exposure.length > 0 && (
          <View style={[styles.exposure, styles.divided]}>
            {exposure.map((value, i) => (
              <Text key={value} style={[styles.cell, i > 0 && styles.cellDivided]}>
                {value}
              </Text>
            ))}
          </View>
        )}
      </View>
      {where && <MapCard latitude={where.latitude} longitude={where.longitude} place={place} />}
    </View>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingTop: 16, gap: 12 },
  card: { backgroundColor: PlatformColor('secondarySystemBackground'), borderRadius: 26, overflow: 'hidden' },
  section: { paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PlatformColor('separator') },
  capped: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PlatformColor('separator') },
  caption: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14, fontSize: 17, color: PlatformColor('label') },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { color: PlatformColor('label'), fontSize: 17, flexShrink: 1 },
  secondary: { color: PlatformColor('secondaryLabel'), fontSize: 17 },
  detail: { color: PlatformColor('secondaryLabel'), fontSize: 17 },
  marks: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  storage: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  storageText: { color: PlatformColor('secondaryLabel'), fontSize: 17, flexShrink: 1 },
  actionButton: { flexShrink: 0 },
  action: { color: PlatformColor('link'), fontSize: 17 },
  badge: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: PlatformColor('tertiarySystemFill') },
  badgeText: { color: PlatformColor('label'), fontSize: 13, fontWeight: '500' },
  round: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: PlatformColor('tertiarySystemFill'),
  },
  exposure: { flexDirection: 'row', paddingVertical: 12 },
  cell: { flex: 1, textAlign: 'center', color: PlatformColor('secondaryLabel'), fontSize: 13 },
  cellDivided: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: PlatformColor('separator') },
  map: { height: MAP_HEIGHT, backgroundColor: PlatformColor('quaternarySystemFill') },
  mapCard: { backgroundColor: PlatformColor('secondarySystemBackground'), borderRadius: 26, overflow: 'hidden', paddingBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 10 },
  place: { color: PlatformColor('label'), fontSize: 15, flexShrink: 1 },
})
