import type { SharedAsset } from '@imagery/contracts'
import * as Clipboard from 'expo-clipboard'
import { Image } from 'expo-image'
import * as ImagePicker from 'expo-image-picker'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { useVideoPlayer, VideoView } from 'expo-video'
import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  PlatformColor,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { duration } from '@/lib/format'
import {
  addPhotos,
  clearAdding,
  forgetLink,
  type JoinedLink,
  joinLinkAs,
  linkMedia,
  refreshLink,
  removeOwn,
  saveToPhotos,
  unlockLink,
  useAdding,
  useJoinedLink,
} from '@/lib/joined-links'

const GAP = 2
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
const wall = (local: string) => Date.parse(`${local}Z`)

function promptName(token: string, then: () => void) {
  Alert.prompt('Your Name', 'Everyone with the link sees it beside the photos you add.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Continue',
      onPress: async (name?: string) => {
        if (!name?.trim()) return
        try {
          const given = await joinLinkAs(token, name.trim())
          if (given !== name.trim()) Alert.alert(`You're ${given}`, `Someone here already goes by ${name.trim()}.`, [{ text: 'OK', onPress: then }])
          else then()
        } catch (error) {
          Alert.alert("Couldn't Continue", error instanceof Error ? error.message : String(error))
        }
      },
    },
  ])
}

async function pickAndAdd(token: string) {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos', 'livePhotos'],
    allowsMultipleSelection: true,
    selectionLimit: 0,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    quality: 1,
  })
  if (!result.canceled && result.assets.length > 0) void addPhotos(token, result.assets)
}

function Tile({ link, asset, size, onPress }: { link: JoinedLink; asset: SharedAsset; size: number; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{ width: size, height: size }} accessibilityRole="imagebutton" accessibilityLabel={asset.kind === 'video' ? 'Video' : 'Photo'}>
      <Image
        source={{ uri: linkMedia(link, asset.id, 'thumbnail', asset.version) }}
        placeholder={asset.thumbhash ? { thumbhash: asset.thumbhash } : undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        recyclingKey={asset.id}
      />
      {asset.kind === 'video' && <Text style={styles.badge}>{duration(asset.durationMs)}</Text>}
      {asset.kind === 'live' && <SymbolView name="livephoto" tintColor="white" size={14} style={styles.live} />}
    </Pressable>
  )
}

function VideoPage({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.play()
  })
  return <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls />
}

/** The link's photos one at a time, swiped between, with what the link lets this iPhone do to each. */
function LinkViewer({ link, assets, start, allowDownload, onClose }: { link: JoinedLink; assets: SharedAsset[]; start: number; allowDownload: boolean; onClose: () => void }) {
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [index, setIndex] = useState(start)
  const current = assets[index]
  const [busy, setBusy] = useState(false)
  if (!current) return null
  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.viewer}>
        <FlatList
          data={assets}
          horizontal
          pagingEnabled
          initialScrollIndex={start}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          showsHorizontalScrollIndicator={false}
          keyExtractor={(a) => a.id}
          onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
          renderItem={({ item, index: i }) => (
            <View style={{ width, height }}>
              {item.kind === 'video' && i === index ? (
                <VideoPage uri={linkMedia(link, item.id, 'original')} />
              ) : (
                <Image
                  source={{ uri: linkMedia(link, item.id, 'preview', item.version) }}
                  placeholder={item.thumbhash ? { thumbhash: item.thumbhash } : undefined}
                  style={StyleSheet.absoluteFill}
                  contentFit="contain"
                />
              )}
            </View>
          )}
        />
        <View style={[styles.viewerBar, { paddingTop: insets.top + 6 }]}>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
            <SymbolView name="xmark" tintColor="white" size={20} style={styles.icon} />
          </Pressable>
          <View style={styles.viewerTitle}>
            <Text style={styles.viewerDate}>
              {dateFormat.format(wall(current.takenLocal))} · {timeFormat.format(wall(current.takenLocal))}
            </Text>
            <Text style={styles.viewerBy}>
              {[current.yours ? 'Added by you' : `Added by ${current.addedBy}`, current.place && [current.place.city, current.place.country].filter(Boolean).join(', ')]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
          {allowDownload && (
            <Pressable
              hitSlop={12}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Save to Photos"
              onPress={async () => {
                setBusy(true)
                try {
                  await saveToPhotos(link, current)
                  Alert.alert('Saved to Photos')
                } catch (error) {
                  Alert.alert("Couldn't Save", error instanceof Error ? error.message : String(error))
                } finally {
                  setBusy(false)
                }
              }}
            >
              <SymbolView name="square.and.arrow.down" tintColor="white" size={20} style={styles.icon} />
            </Pressable>
          )}
          {current.yours && (
            <Pressable
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Remove What You Added"
              onPress={() =>
                Alert.alert('Remove This Photo?', 'It leaves the album for everyone.', [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Remove',
                    style: 'destructive',
                    onPress: async () => {
                      try {
                        await removeOwn(link.token, current.id)
                        onClose()
                      } catch (error) {
                        Alert.alert("Couldn't Remove It", error instanceof Error ? error.message : String(error))
                      }
                    },
                  },
                ])
              }
            >
              <SymbolView name="trash" tintColor="white" size={20} style={styles.icon} />
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  )
}

/**
 * An album someone shared by link, opened on this iPhone with no account of its own there: its
 * photos read from the link's server, its password asked for first where it has one, and Add Photos
 * from the camera roll where the link lets people add them.
 */
export default function SharedAlbum() {
  const { token } = useLocalSearchParams<{ token: string }>()
  const { link, view } = useJoinedLink(token)
  const adding = useAdding(token)
  const { width } = useWindowDimensions()
  const [open, setOpen] = useState<number | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await refreshLink(token)
    } catch (error) {
      Alert.alert("Couldn't Open the Album", error instanceof Error ? error.message : String(error))
    } finally {
      setRefreshing(false)
    }
  }, [token])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const columns = Math.max(3, Math.round(width / 130))
  const size = (width - GAP * (columns - 1)) / columns

  const add = () => {
    if (!link) return
    if (link.guestToken) void pickAndAdd(token)
    else promptName(token, () => void pickAndAdd(token))
  }

  const unlock = () =>
    Alert.prompt(
      'Password',
      'This album asks for a password.',
      async (password) => {
        try {
          await unlockLink(token, password)
        } catch (error) {
          Alert.alert("Couldn't Open the Album", error instanceof Error ? error.message : String(error))
        }
      },
      'secure-text',
    )

  if (!link) {
    return (
      <View style={styles.center}>
        <Text style={styles.message}>This album is no longer on this iPhone.</Text>
      </View>
    )
  }

  const status = adding
    ? adding.done + adding.failed < adding.total
      ? `Adding ${Math.min(adding.done + adding.failed + 1, adding.total)} of ${adding.total}…`
      : adding.failed > 0
        ? `${adding.failed} couldn't be added: ${adding.error}`
        : null
    : null

  return (
    <>
      <Stack.Screen options={{ title: view?.name ?? link.name ?? 'Shared Album' }} />
      <Stack.Toolbar placement="right">
        {view?.access === 'add' && <Stack.Toolbar.Button icon="plus" accessibilityLabel="Add Photos" onPress={add} />}
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More">
          <Stack.Toolbar.MenuAction icon="doc.on.doc" onPress={() => void Clipboard.setStringAsync(`${link.base}/s/${link.token}`)}>
            Copy Link
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="safari" onPress={() => void Linking.openURL(`${link.base}/s/${link.token}`)}>
            Open in Safari
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction
            icon="minus.circle"
            destructive
            onPress={() => {
              forgetLink(token)
              router.back()
            }}
          >
            Remove from Collections
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <FlatList
        key={columns}
        data={view?.assets ?? []}
        numColumns={columns}
        keyExtractor={(a) => a.id}
        contentInsetAdjustmentBehavior="automatic"
        columnWrapperStyle={columns > 1 ? { gap: GAP } : undefined}
        contentContainerStyle={{ gap: GAP, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={
          <View style={styles.header}>
            {view && (
              <Text style={styles.subtitle}>
                Shared by {view.owner} · {view.assets.length === 1 ? '1 item' : `${view.assets.length.toLocaleString()} items`}
                {link.guestName ? ` · You're adding as ${link.guestName}` : ''}
              </Text>
            )}
            {status && (
              <Pressable style={styles.status} onPress={() => adding && adding.failed > 0 && clearAdding(token)}>
                {adding && adding.done + adding.failed < adding.total && <ActivityIndicator />}
                <Text style={styles.statusText}>{status}</Text>
              </Pressable>
            )}
            {link.state === 'locked' && (
              <View style={styles.state}>
                <Text style={styles.stateTitle}>This album asks for a password.</Text>
                <Pressable onPress={unlock} accessibilityRole="button">
                  <Text style={styles.tint}>Enter Password</Text>
                </Pressable>
              </View>
            )}
            {link.state === 'expired' && <Text style={styles.stateTitle}>This link has expired. Ask whoever sent it for a new one.</Text>}
            {link.state === 'gone' && <Text style={styles.stateTitle}>This link doesn't work any more. It may have been turned off.</Text>}
            {view && view.assets.length === 0 && (
              <Text style={styles.stateTitle}>{view.access === 'add' ? 'Nothing here yet. Add photos from your library.' : 'Nothing here yet.'}</Text>
            )}
          </View>
        }
        renderItem={({ item, index }) => <Tile link={link} asset={item} size={size} onPress={() => setOpen(index)} />}
      />
      {open !== null && view && <LinkViewer link={link} assets={view.assets} start={open} allowDownload={view.allowDownload} onClose={() => setOpen(null)} />}
    </>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  message: { fontSize: 17, color: PlatformColor('secondaryLabel'), textAlign: 'center' },
  header: { paddingHorizontal: 16, paddingBottom: 12, gap: 8 },
  subtitle: { fontSize: 15, color: PlatformColor('secondaryLabel') },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { fontSize: 15, color: PlatformColor('label'), flexShrink: 1 },
  state: { gap: 8, marginTop: 24, alignItems: 'flex-start' },
  stateTitle: { fontSize: 17, color: PlatformColor('label'), marginTop: 8 },
  tint: { fontSize: 17, color: PlatformColor('systemBlue') },
  badge: { position: 'absolute', right: 5, bottom: 4, color: 'white', fontSize: 12, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 2 },
  live: { position: 'absolute', left: 5, top: 5, width: 14, height: 14 },
  viewer: { flex: 1, backgroundColor: 'black' },
  viewerBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0))',
  },
  viewerTitle: { flex: 1 },
  viewerDate: { color: 'white', fontSize: 15, fontWeight: '600' },
  viewerBy: { color: 'rgba(255,255,255,0.8)', fontSize: 12 },
  icon: { width: 22, height: 22 },
})
