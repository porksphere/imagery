import { GlassView } from 'expo-glass-effect'
import { Image } from 'expo-image'
import { router, Stack } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { useVideoPlayer, VideoView } from 'expo-video'
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  runOnJS,
  runOnUI,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated'
import { SafeAreaView } from 'react-native-safe-area-context'
import { addToAlbum, copyAsset, deleteAssets, deleteForever, duplicateAsset, recoverAssets, setFavorite, shareAsset } from '@/lib/actions'
import { setArchived } from '@/lib/archive'
import { useAccount } from '@/core/account'
import { useAlbums } from '@/lib/albums'
import { addToServerAlbum, promptNewAlbum, removeFromServerAlbum, useServerAlbums } from '@/lib/server-albums'
import { startShareLink } from '@/lib/share-links'
import { isBackedUp } from '@/core/backup'
import { backUp, downloadToIPhone, removeFromIPhone } from '@/lib/back-up'
import { placeTitle } from '@imagery/places'
import { useAssetDetails, usePhotoPlace, useServerPlace } from '@/lib/asset-details'
import { dateTitle, dayTitle, timeTitle } from '@/lib/format'
import { findAsset, type GridAsset, isRemote, listFromKey, useAssets } from '@/lib/library'
import { imageSource, remoteVideoSource } from '@/lib/media-source'
import { noteVideo } from '@/lib/diagnostics'
import { withFling } from '@/lib/fling'
import { hideTile, measureTile, type Rect, takeOrigin } from '@/lib/viewer-transition'
import { LivePhotoView } from '../../modules/imagery-media'
import { StatusBarCapture } from '../../modules/nav-bar-title'
import { Filmstrip } from './Filmstrip'
import { InfoPanel } from './InfoPanel'
import { Backdrop, drag, fitted, flyBack, flyHome, flyIn, Flyer, lift, settle, useFlight } from './PhotoFlight'

/** Between two photos as they pass, as Photos leaves it. */
const PAGE_GAP = 40
// A drag this far down the screen, or this fast, closes the viewer when let go of; up, it opens
// the photo's info.
const CLOSE_DISTANCE = 0.08
const CLOSE_VELOCITY = 800
/** How far the info comes up before it scrolls, as a share of the screen: Photos' lower half. */
const INFO_SHARE = 0.5
/** The info moves on springs, as Photos' does: a release carries its speed into the settle, and
 *  opening it lands with a little give. */
const INFO_SPRING = { dampingRatio: 0.78, duration: 420 }
/** Back into an edge it was pulled or flung past, as a scroll view comes back. */
const INFO_EDGE = { dampingRatio: 1, duration: 380 }
/** Closing never bounces: past its rest the photo would shrink below the screen's fit. */
const INFO_CLOSE = { dampingRatio: 1, duration: 360, overshootClamping: true }
/** A drag of the info faster than this (points a second) opens or closes it, however far it went. */
const INFO_FLICK = 500

/** Photos' title capsule, on glass: the town over the date and time where the photo says where it
 *  was taken, and otherwise the day over the time. */
function TitleCapsule({ asset }: { asset: GridAsset }) {
  const details = useAssetDetails(asset.id)
  const serverPlace = useServerPlace(asset.id)
  const at = details?.latitude !== undefined && details.longitude !== undefined ? { latitude: details.latitude, longitude: details.longitude } : serverPlace
  const found = usePhotoPlace(asset.id, at)
  const place = found ? placeTitle(found) : null
  return (
    <GlassView style={styles.capsule} glassEffectStyle="regular">
      <Text style={styles.day}>{place ?? dayTitle(asset.created)}</Text>
      <Text style={styles.time}>
        {place ? `${dateTitle(asset.created)}  ${timeTitle(asset.created)}` : timeTitle(asset.created)}
      </Text>
    </GlassView>
  )
}

/** Under the title, as Photos marks them: LIVE, which plays the photo, and PORTRAIT. */
function Pills({ asset, onLive }: { asset: GridAsset; onLive: () => void }) {
  const details = useAssetDetails(asset.id)
  const live = asset.live && !asset.video && !isRemote(asset.id) && LivePhotoView !== null
  const portrait = details?.portrait === true
  if (!live && !portrait) return null
  return (
    <View style={styles.pills} pointerEvents="box-none">
      {live && (
        <Pressable onPress={onLive} accessibilityRole="button" accessibilityLabel="Play Live Photo">
          <GlassView style={styles.pill} glassEffectStyle="regular">
            <SymbolView name="livephoto" tintColor={PlatformColor('label')} size={14} />
            <Text style={styles.pillText}>LIVE</Text>
          </GlassView>
        </Pressable>
      )}
      {portrait && (
        <GlassView style={styles.pill} glassEffectStyle="regular">
          <SymbolView name="f.cursive.circle" tintColor={PlatformColor('label')} size={14} />
          <Text style={styles.pillText}>PORTRAIT</Text>
        </GlassView>
      )}
    </View>
  )
}

/** The viewer's frame in the window. */
interface Page {
  x: number
  y: number
  width: number
  height: number
}

/** A rect in the window as the viewer's, or null where its middle is off the viewer. */
function inPage(rect: Rect | null, page: Page): Rect | null {
  if (!rect) return null
  const r = { x: rect.x - page.x, y: rect.y - page.y, width: rect.width, height: rect.height }
  const cx = r.x + r.width / 2
  const cy = r.y + r.height / 2
  return cx > 0 && cx < page.width && cy > 0 && cy < page.height ? r : null
}

interface PageProps {
  asset: GridAsset
  width: number
  height: number
  onReady?: () => void
}

function PhotoPage({
  asset,
  width,
  height,
  onReady,
  onTap,
  onZoom,
  active,
  playToken,
}: PageProps & { onTap: () => void; onZoom: (zoomed: boolean) => void; active: boolean; playToken: number }) {
  const { width: w, height: h } = fitted(asset, { width, height })
  const live = asset.live && !isRemote(asset.id) && LivePhotoView !== null
  return (
    <ScrollView
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      maximumZoomScale={4}
      minimumZoomScale={1}
      bouncesZoom
      centerContent
      // At rest the page doesn't scroll, so a drag down is left to the viewer's close.
      alwaysBounceVertical={false}
      alwaysBounceHorizontal={false}
      scrollEventThrottle={16}
      onScroll={(e) => onZoom((e.nativeEvent.zoomScale ?? 1) > 1.01)}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      {/* Held, a Live Photo plays rather than the hold ending in a tap. */}
      <Pressable onPress={onTap} onLongPress={live ? ignore : undefined} style={[styles.page, { width, height }]}>
        <Image source={imageSource(asset.id)} style={{ width: w, height: h }} contentFit="contain" onLoad={onReady} />
        {live && LivePhotoView && (
          <LivePhotoView
            assetId={asset.id.slice('ph://'.length)}
            active={active}
            playToken={playToken}
            style={[StyleSheet.absoluteFill, styles.live, { width: w, height: h, left: (width - w) / 2, top: (height - h) / 2 }]}
          />
        )}
      </Pressable>
    </ScrollView>
  )
}

function VideoPage({ asset, width, height, onReady, active }: PageProps & { active: boolean }) {
  // expo-video plays a ph:// asset itself, asking PhotoKit for it and streaming it from iCloud
  // where it is only there; a video only on the server streams from it.
  const source = useMemo(() => remoteVideoSource(asset.id) ?? asset.id, [asset.id])
  const player = useVideoPlayer(source, (p) => {
    p.loop = false
  })
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const subscription = player.addListener('statusChange', ({ status, error }) => {
      noteVideo(asset.id, status, error?.message)
      if (status === 'readyToPlay') setReady(true)
    })
    return () => subscription.remove()
  }, [player, asset.id])
  // It plays as the viewer comes to it, as Photos' does, and stops when the viewer moves on.
  useEffect(() => {
    if (active) player.play()
    else player.pause()
  }, [active, player])
  const { width: w, height: h } = fitted(asset, { width, height })
  return (
    <View style={[styles.page, { width, height }]}>
      <VideoView player={player} style={{ width, height }} contentFit="contain" nativeControls />
      {/* Its still, until the video has a picture: the player is black before then. */}
      {!ready && (
        <View style={[StyleSheet.absoluteFill, styles.page]} pointerEvents="none">
          <Image source={imageSource(asset.id)} style={{ width: w, height: h }} contentFit="contain" onLoad={onReady} />
        </View>
      )}
    </View>
  )
}

/**
 * One photo or video at a time, over the grid. It opens and closes the way Photos does: the grid
 * stays where it is underneath, a copy of the photo flies between its tile and the screen, and the
 * viewer's background fades in and out across the whole screen under it. A drag down takes the
 * photo off the page and fades the background with the finger; let go, it flies home into its tile.
 */
export function Viewer({ id, scopeKey }: { id: string; scopeKey: string }) {
  const list = listFromKey(scopeKey)
  const { assets } = useAssets(list.scope, list.filter)
  const albums = useAlbums()
  const ownAlbums = useServerAlbums()
  const account = useAccount()
  // The grid opened this page, so the list is already loaded; where it starts is fixed at open.
  const [start] = useState(() => Math.max(0, assets.findIndex((a) => a.id === id)))
  const [index, setIndex] = useState(start)
  const [page, setPage] = useState<Page | null>(null)
  const [flyerReady, setFlyerReady] = useState(false)
  // Shown, the bars and the system's background; hidden, neither, on black.
  const [controls, setControls] = useState(true)
  const [open, setOpen] = useState(false)
  const [settled, setSettled] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [playToken, setPlayToken] = useState(0)
  // The info panel: mounted while any of it shows, open once it has come up.
  const [infoShown, setInfoShown] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  // How far the info has come up, in points. Up to `reveal` the photo grows to the screen's width
  // and slides into the top half as the panel comes up under it, as Photos does; past it, the photo
  // and the panel scroll up together, one page, until the panel's end is in view.
  const infoY = useSharedValue(0)
  const infoOn = useSharedValue(false)
  const reveal = useSharedValue(0)
  const panelLength = useSharedValue(0)
  const fillScale = useSharedValue(1)
  const fillShift = useSharedValue(0)
  // What a vertical drag is doing: 0 undecided, 1 taking the photo away, 2 the info.
  const dragMode = useSharedValue(0)
  const dragStart = useSharedValue(0)
  // The drag's own speed (points a second, down positive): the release's isn't always reported.
  const dragSpeed = useSharedValue(0)
  const dragLastY = useSharedValue(0)
  const dragLastTime = useSharedValue(0)
  // A fling that ran past the top of the open info: the photo and the panel go down together, the
  // photo at its full width, and come back, rather than the photo starting to shrink back to fit.
  const bouncing = useSharedValue(false)
  const root = useRef<ComponentRef<typeof View>>(null)
  const pager = useRef<FlatList<GridAsset>>(null)
  const started = useRef(false)
  const flown = useRef(false)
  const pageReady = useRef(false)
  const handedOver = useRef(false)
  const closing = useRef(false)
  const home = useRef<Promise<Rect | null> | null>(null)
  const f = useFlight()
  const current = assets[index] ?? findAsset(id)
  // The photo the gestures act on, kept out of their config so a new photo doesn't remake them.
  const currentId = useRef(current?.id)
  useEffect(() => {
    currentId.current = current?.id
  }, [current])

  const showInfo = useCallback(() => {
    setInfoShown(true)
    setInfoOpen(true)
    infoOn.value = true
    bouncing.value = false
    infoY.value = withSpring(reveal.value, INFO_SPRING)
  }, [infoY, infoOn, reveal, bouncing])

  const hideInfo = useCallback(() => {
    setInfoOpen(false)
    infoOn.value = false
    bouncing.value = false
    infoY.value = withSpring(0, INFO_CLOSE, (done) => {
      if (done) runOnJS(setInfoShown)(false)
    })
  }, [infoY, infoOn, bouncing])

  // The info's drag, shared by the photo and the panel, made once.
  const infoDrag = useMemo(() => {
    // iOS's rubber band: the further past the edge, the less each point of finger moves it.
    const rubber = (over: number, span: number) => {
      'worklet'
      return (1 - 1 / ((over * 0.55) / Math.max(1, span) + 1)) * span
    }
    const settleTo = (target: number, velocity: number) => {
      'worklet'
      infoOn.value = target > 0
      bouncing.value = false
      runOnJS(setInfoOpen)(target > 0)
      infoY.value = withSpring(target, { ...(target > 0 ? INFO_SPRING : INFO_CLOSE), velocity }, (done) => {
        if (done && target === 0) runOnJS(setInfoShown)(false)
      })
    }
    return {
      start: () => {
        'worklet'
        cancelAnimation(infoY)
        // Caught mid-bounce above the top, the drag goes on moving the page; anywhere else it is an
        // ordinary drag.
        if (bouncing.value && infoY.value >= reveal.value) bouncing.value = false
        dragStart.value = infoY.value
        dragSpeed.value = 0
        dragLastTime.value = 0
      },
      follow: (translationY: number) => {
        'worklet'
        const now = Date.now()
        const dt = now - dragLastTime.value
        const speed = dt > 0 ? ((translationY - dragLastY.value) / dt) * 1000 : 0
        dragSpeed.value = dragLastTime.value === 0 || dt > 100 ? 0 : dragSpeed.value * 0.4 + speed * 0.6
        dragLastY.value = translationY
        dragLastTime.value = now
        const shown = reveal.value
        const max = Math.max(shown, panelLength.value)
        const y = dragStart.value - translationY
        if (y > max) infoY.value = max + rubber(y - max, shown)
        else if (bouncing.value && y < shown) infoY.value = shown - rubber(shown - y, shown)
        else infoY.value = Math.max(0, y)
      },
      release: (canceled: boolean, velocityY: unknown) => {
        'worklet'
        const shown = reveal.value
        const max = Math.max(shown, panelLength.value)
        const y = infoY.value
        const v = typeof velocityY === 'number' && velocityY !== 0 ? velocityY : dragSpeed.value
        if (!infoOn.value) {
          settleTo(!canceled && (v < -INFO_FLICK || (v < INFO_FLICK && y > shown * 0.35)) ? shown : 0, -v)
        } else if (bouncing.value && y < shown) {
          infoY.value = withSpring(shown, { ...INFO_EDGE, velocity: -v }, (done) => {
            if (done) bouncing.value = false
          })
        } else if (y < shown * 0.8 || (v > INFO_FLICK && y < shown * 1.1)) {
          settleTo(0, -v)
        } else if (y > max) {
          infoY.value = withSpring(max, { ...INFO_EDGE, velocity: -v })
        } else if (y < shown) {
          infoY.value = withSpring(shown, { ...INFO_EDGE, velocity: -v })
        } else {
          // Flung, it coasts, and runs past the top or the end and comes back, as a scroll view
          // does; the photo keeps its full width while it is past the top.
          bouncing.value = true
          infoY.value = withFling(-v, shown, max, () => {
            bouncing.value = false
          })
        }
      },
    }
  }, [infoOn, infoY, reveal, panelLength, dragStart, dragSpeed, dragLastY, dragLastTime, bouncing])

  // The filmstrip moves the viewer through the photos it passes.
  const scrub = useCallback((i: number) => {
    setIndex(i)
    setZoomed(false)
    pager.current?.scrollToIndex({ index: i, animated: false })
  }, [])

  useEffect(() => {
    if (!page || !current) return
    f.rest.value = fitted(current, page)
    f.pageHeight.value = page.height
    // With the info up, the photo fills the screen's width, centred in what the panel leaves.
    const shown = Math.round(page.height * INFO_SHARE)
    reveal.value = shown
    fillScale.value = Math.max(1, page.width / Math.max(1, fitted(current, page).width))
    fillShift.value = (page.height - shown) / 2 - page.height / 2
    if (started.current && !closing.current) hideTile(current.id)
  }, [page, current, f, reveal, fillScale, fillShift])

  useEffect(() => () => hideTile(null), [])

  const handOver = useCallback(() => {
    if (!flown.current || !pageReady.current || closing.current || handedOver.current) return
    handedOver.current = true
    runOnUI(settle)(f)
    setSettled(true)
  }, [f])

  const onFlown = useCallback(() => {
    flown.current = true
    handOver()
    // A page whose picture never says it loaded still takes over.
    setTimeout(() => {
      pageReady.current = true
      handOver()
    }, 400)
  }, [handOver])

  const onPageReady = useCallback(() => {
    pageReady.current = true
    handOver()
  }, [handOver])

  // Opens once the viewer knows where it is and the copy has its picture, or a moment later anyway.
  useEffect(() => {
    if (!page || started.current) return
    const go = () => {
      if (started.current) return
      started.current = true
      void takeOrigin(id).then((origin) => {
        if (closing.current) return
        hideTile(id)
        setOpen(true)
        runOnUI(flyIn)(f, inPage(origin, page), onFlown)
      })
    }
    if (flyerReady) {
      go()
      return
    }
    const timer = setTimeout(go, 250)
    return () => clearTimeout(timer)
  }, [page, flyerReady, id, f, onFlown])

  const close = useCallback(async () => {
    if (closing.current || !page || !current) return
    closing.current = true
    if (infoY.value > 0) {
      setInfoOpen(false)
      infoOn.value = false
      bouncing.value = false
      infoY.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) })
      await new Promise((resolve) => setTimeout(resolve, 180))
      setInfoShown(false)
    }
    setLeaving(true)
    setSettled(false)
    runOnUI(lift)(f)
    hideTile(current.id)
    const tile = await (home.current ?? measureTile(current.id))
    const done = () => {
      hideTile(null)
      requestAnimationFrame(() => router.back())
    }
    runOnUI(flyHome)(f, inPage(tile, page), done)
  }, [page, current, f, infoY, infoOn, bouncing])

  // The tile is measured as the drag starts, so a release flies home without waiting on it.
  const beginDrag = useCallback(() => {
    setLeaving(true)
    if (current) home.current = measureTile(current.id)
  }, [current])

  const endDrag = useCallback(() => {
    home.current = null
    setLeaving(false)
  }, [])

  // Kept between renders: the handler takes a new config as a new gesture, dropping a drag under way.
  // A drag down takes the photo away; up, it slides the photo up and the info panel up under it,
  // as Photos does, and with the panel up a drag either way moves it.
  const panConfig = useMemo(
    () => ({
      enabled: settled && !zoomed,
      activeOffsetY: [-10, 10] as [number, number],
      failOffsetX: [-15, 15] as [number, number],
      onActivate: () => {
        'worklet'
        dragMode.value = 0
      },
      onUpdate: (e: { translationX: number; translationY: number }) => {
        'worklet'
        if (dragMode.value === 0) {
          if (infoOn.value || e.translationY < 0) {
            dragMode.value = 2
            infoDrag.start()
            runOnJS(setInfoShown)(true)
          } else {
            dragMode.value = 1
            lift(f)
            runOnJS(beginDrag)()
          }
        }
        if (dragMode.value === 1) {
          drag(f, e.translationX, e.translationY)
        } else {
          infoDrag.follow(e.translationY)
        }
      },
      onDeactivate: (e: { canceled?: boolean; translationY: number; velocityY?: number }) => {
        'worklet'
        if (dragMode.value === 2) {
          dragMode.value = 0
          infoDrag.release(e.canceled === true, e.velocityY)
          return
        }
        dragMode.value = 0
        const velocity = typeof e.velocityY === 'number' ? e.velocityY : 0
        const away =
          e.canceled !== true &&
          e.translationY > 0 &&
          (e.translationY > CLOSE_DISTANCE * f.pageHeight.value || velocity > CLOSE_VELOCITY)
        if (away) {
          runOnJS(close)()
        } else {
          flyBack(f)
          runOnJS(endDrag)()
        }
      },
    }),
    [settled, zoomed, f, beginDrag, close, endDrag, dragMode, infoOn, infoDrag],
  )
  const pan = usePanGesture(panConfig)

  // The panel takes the same drag: scrolling the info moves the photo with it, and pulling it down
  // past its start puts the photo back.
  const panelPanConfig = useMemo(
    () => ({
      enabled: infoShown,
      activeOffsetY: [-8, 8] as [number, number],
      failOffsetX: [-20, 20] as [number, number],
      onActivate: () => {
        'worklet'
        infoDrag.start()
      },
      onUpdate: (e: { translationY: number }) => {
        'worklet'
        infoDrag.follow(e.translationY)
      },
      onDeactivate: (e: { canceled?: boolean; velocityY?: number }) => {
        'worklet'
        infoDrag.release(e.canceled === true, e.velocityY)
      },
    }),
    [infoShown, infoDrag],
  )
  const panelPan = usePanGesture(panelPanConfig)

  const pagesStyle = useAnimatedStyle(() => {
    const shown = reveal.value
    const y = bouncing.value ? Math.max(infoY.value, shown) : infoY.value
    const below = bouncing.value ? Math.max(0, shown - infoY.value) : 0
    const p = shown > 0 ? Math.min(1, y / shown) : 0
    return {
      opacity: f.pages.value,
      transform: [{ translateY: fillShift.value * p - Math.max(0, y - shown) + below }, { scale: 1 + (fillScale.value - 1) * p }],
    }
  })
  const panelStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -infoY.value }] }))
  // The filmstrip and the pills fade out over the first part of the info's way up, under the panel.
  const underInfoStyle = useAnimatedStyle(() => {
    const shown = reveal.value
    const p = shown > 0 ? infoY.value / shown : 0
    return { opacity: Math.max(0, 1 - p * 1.6) }
  })

  if (!current) return null


  const inTrash = list.scope.kind === 'trash'
  // Shown from one of Imagery's albums: a photo can be taken out of it here.
  const inAlbum = list.scope.kind === 'serverAlbum' ? list.scope.id : null
  const inArchive = list.scope.kind === 'archive'
  // The photo has left the list the viewer was opened from: on to the next, or back if none.
  const leaveList = () => {
    if (assets.length <= 1) {
      hideTile(null)
      router.back()
    } else {
      setIndex((i) => Math.min(i, assets.length - 2))
    }
  }
  const remove = async () => {
    if (await (inTrash ? recoverAssets([current.id]) : deleteAssets([current.id]))) leaveList()
  }
  const deletePermanently = async () => {
    if (await deleteForever([current.id])) leaveList()
  }
  // Archiving takes a photo out of every list but its albums; unarchiving, out of the archive.
  const archive = async () => {
    if ((await setArchived([current.id], !inArchive)) && !inAlbum) leaveList()
  }

  const bars = controls && open && !leaving
  // A photo only on the server can be favorited and deleted there; the rest are the photo library's.
  const onPhone = !isRemote(current.id)
  return (
    <View
      ref={root}
      style={styles.root}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        root.current?.measureInWindow((x, y) => setPage({ x, y, width, height }))
      }}
    >
      <Stack.Screen
        options={{
          headerShown: bars,
          // With the info up the title goes, as in Photos: the panel says when and where.
          headerTitle: () => (infoShown ? <View /> : <TitleCapsule asset={current} />),
          // Photos takes the status bar away with the controls (on the folded Duo, the control bar's
          // clock and signal); a drag away leaves it as it is.
          statusBarHidden: !controls,
          statusBarAnimation: 'fade',
        }}
      />
      {StatusBarCapture && <StatusBarCapture style={styles.marker} />}
      {bars && (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button icon="chevron.left" accessibilityLabel="Back" onPress={close} />
        </Stack.Toolbar>
      )}
      {bars && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="square.and.arrow.up"
            accessibilityLabel="Share"
            disabled={!onPhone}
            onPress={() => shareAsset(current.id)}
          />
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More" disabled={!onPhone && !account}>
            {onPhone && (
              <Stack.Toolbar.Menu inline>
                <Stack.Toolbar.MenuAction icon="doc.on.doc" onPress={() => copyAsset(current.id)}>
                  Copy
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction icon="plus.square.on.square" onPress={() => duplicateAsset(current.id)}>
                  Duplicate
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            )}
            {/* This iPhone's copy and the server's: back it up, let it go, or bring it back. */}
            {account && (
              <Stack.Toolbar.Menu inline>
                {!onPhone ? (
                  <Stack.Toolbar.MenuAction icon="square.and.arrow.down" onPress={() => downloadToIPhone([current.id])}>
                    Download to iPhone
                  </Stack.Toolbar.MenuAction>
                ) : isBackedUp(current.id) ? (
                  <Stack.Toolbar.MenuAction icon="iphone.slash" onPress={() => removeFromIPhone([current.id])}>
                    Remove from iPhone
                  </Stack.Toolbar.MenuAction>
                ) : (
                  <Stack.Toolbar.MenuAction icon="icloud.and.arrow.up" onPress={() => backUp([current.id])}>
                    Back Up
                  </Stack.Toolbar.MenuAction>
                )}
                <Stack.Toolbar.MenuAction icon="link" onPress={() => startShareLink({ kind: 'photos', ids: [current.id] })}>
                  Share Link
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            )}
            {/* Signed in, Imagery's albums, any photo; signed out, the iPhone's own, its photos. */}
            {(account || onPhone) && (
              <Stack.Toolbar.Menu inline>
                <Stack.Toolbar.Menu title="Add to Album" icon="rectangle.stack.badge.plus">
                  {account ? (
                    // An array, not a fragment: the toolbar reads only its menu's direct children.
                    [
                      <Stack.Toolbar.MenuAction key="new" icon="plus" onPress={() => promptNewAlbum([current.id])}>
                        New Album…
                      </Stack.Toolbar.MenuAction>,
                      ...ownAlbums
                        .filter((album) => album.id !== inAlbum)
                        .map((album) => (
                          <Stack.Toolbar.MenuAction key={album.id} onPress={() => void addToServerAlbum(album.id, [current.id])}>
                            {album.name}
                          </Stack.Toolbar.MenuAction>
                        )),
                    ]
                  ) : (
                    albums.map((album) => (
                      <Stack.Toolbar.MenuAction key={album.id} onPress={() => addToAlbum(current.id, album.id)}>
                        {album.title}
                      </Stack.Toolbar.MenuAction>
                    ))
                  )}
                </Stack.Toolbar.Menu>
                {inAlbum && (
                  <Stack.Toolbar.MenuAction icon="minus.circle" onPress={() => void removeFromServerAlbum(inAlbum, [current.id])}>
                    Remove from Album
                  </Stack.Toolbar.MenuAction>
                )}
                {account && (
                  <Stack.Toolbar.MenuAction icon="archivebox" onPress={() => void archive()}>
                    {inArchive ? 'Unarchive' : 'Archive'}
                  </Stack.Toolbar.MenuAction>
                )}
              </Stack.Toolbar.Menu>
            )}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      )}
      {bars && inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Button onPress={() => void deletePermanently()}>Delete</Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button onPress={remove}>Recover</Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      {bars && !inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon={current.favorite ? 'heart.fill' : 'heart'}
            accessibilityLabel={current.favorite ? 'Unfavorite' : 'Favorite'}
            onPress={() => setFavorite(current.id, !current.favorite)}
          />
          <Stack.Toolbar.Button
            icon={infoOpen ? 'info.circle.fill' : 'info.circle'}
            accessibilityLabel="Info"
            onPress={infoOpen ? hideInfo : showInfo}
          />
          <Stack.Toolbar.Button icon="slider.horizontal.3" accessibilityLabel="Edit" disabled />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button icon="trash" accessibilityLabel="Delete" onPress={remove} />
        </Stack.Toolbar>
      )}
      <Backdrop f={f} chrome={controls} />
      {/* The modal is presented apart from the app's root view, so it carries a root of its own. */}
      <GestureHandlerRootView style={StyleSheet.absoluteFill}>
        {page && (
          <GestureDetector gesture={pan}>
            <Animated.View style={[StyleSheet.absoluteFill, pagesStyle]}>
              {/* A page and the gap after it are one stop of the pager, which runs past the
                  screen's right edge by the gap, so the photos pass with the gap between them. */}
              <FlatList
                ref={pager}
                style={{ width: page.width + PAGE_GAP }}
                data={assets}
                horizontal
                pagingEnabled
                directionalLockEnabled
                initialScrollIndex={start}
                getItemLayout={(_, i) => ({ length: page.width + PAGE_GAP, offset: (page.width + PAGE_GAP) * i, index: i })}
                keyExtractor={(a) => a.id}
                extraData={`${index}:${page.width}:${page.height}:${playToken}:${infoOpen}`}
                windowSize={3}
                initialNumToRender={1}
                maxToRenderPerBatch={2}
                showsHorizontalScrollIndicator={false}
                onMomentumScrollEnd={(e) => {
                  setIndex(Math.round(e.nativeEvent.contentOffset.x / (page.width + PAGE_GAP)))
                  setZoomed(false)
                }}
                renderItem={({ item, index: i }) => {
                  const onReady = i === start ? onPageReady : undefined
                  return (
                    <View style={{ width: page.width + PAGE_GAP, height: page.height }}>
                      {item.video ? (
                        <VideoPage asset={item} width={page.width} height={page.height} onReady={onReady} active={i === index && settled} />
                      ) : (
                        <PhotoPage
                          asset={item}
                          width={page.width}
                          height={page.height}
                          onReady={onReady}
                          onTap={infoOpen ? hideInfo : () => setControls((c) => !c)}
                          onZoom={i === index ? setZoomed : ignore}
                          active={i === index && settled}
                          playToken={i === index ? playToken : 0}
                        />
                      )}
                    </View>
                  )
                }}
              />
            </Animated.View>
          </GestureDetector>
        )}
        {/* Under the info panel, which slides up over them as they fade, as Photos' does. */}
        {bars && settled && (
          <Animated.View
            entering={FadeIn.duration(180)}
            exiting={FadeOut.duration(120)}
            style={styles.top}
            pointerEvents={infoShown ? 'none' : 'box-none'}
          >
            <Animated.View style={underInfoStyle} pointerEvents="box-none">
              <SafeAreaView edges={['top', 'left', 'right']} pointerEvents="box-none">
                <Pills asset={current} onLive={() => setPlayToken((t) => t + 1)} />
              </SafeAreaView>
            </Animated.View>
          </Animated.View>
        )}
        {bars && settled && assets.length > 1 && (
          <Animated.View
            entering={FadeIn.duration(180)}
            exiting={FadeOut.duration(120)}
            style={styles.bottom}
            pointerEvents={infoShown ? 'none' : 'box-none'}
          >
            <Animated.View style={underInfoStyle} pointerEvents="box-none">
              <SafeAreaView edges={['left', 'right', 'bottom']} pointerEvents="box-none">
                <View style={styles.strip}>
                  <Filmstrip assets={assets} index={index} onScrub={scrub} />
                </View>
              </SafeAreaView>
            </Animated.View>
          </Animated.View>
        )}
        {infoShown && page && (
          <GestureDetector gesture={panelPan}>
            <Animated.View
              style={[styles.panel, { top: page.height, minHeight: Math.round(page.height * INFO_SHARE) }, panelStyle]}
              onLayout={(e) => {
                panelLength.value = e.nativeEvent.layout.height
              }}
            >
              <SafeAreaView edges={['left', 'right', 'bottom']}>
                <InfoPanel id={current.id} />
              </SafeAreaView>
            </Animated.View>
          </GestureDetector>
        )}
      </GestureHandlerRootView>
      {page && <Flyer f={f} asset={current} onReady={() => setFlyerReady(true)} />}
    </View>
  )
}

function ignore() {}

const styles = StyleSheet.create({
  root: { flex: 1 },
  marker: { position: 'absolute', width: 0, height: 0 },
  fill: { flex: 1 },
  panel: { position: 'absolute', left: 0, right: 0, backgroundColor: PlatformColor('systemBackground') },
  live: { position: 'absolute' },
  top: { position: 'absolute', top: 0, left: 0, right: 0 },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  strip: { paddingBottom: 10 },
  pills: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 10 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  pillText: { color: PlatformColor('label'), fontSize: 13, fontWeight: '600', letterSpacing: 0.4 },
  page: { alignItems: 'center', justifyContent: 'center' },
  capsule: { paddingHorizontal: 46, paddingVertical: 6, borderRadius: 999, alignItems: 'center' },
  day: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
  time: { color: PlatformColor('label'), fontSize: 12 },
})
