import { GlassView } from 'expo-glass-effect'
import { Image } from 'expo-image'
import { Asset } from 'expo-media-library'
import { router, Stack } from 'expo-router'
import { useVideoPlayer, VideoView } from 'expo-video'
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, FlatList, PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler'
import Animated, { runOnJS, runOnUI, useAnimatedStyle } from 'react-native-reanimated'
import { addToAlbum, copyAsset, deleteAssets, duplicateAsset, recoverAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAlbums } from '@/lib/albums'
import { dayTitle, duration, timeTitle } from '@/lib/format'
import { findAsset, type GridAsset, isRemote, listFromKey, useAssets } from '@/lib/library'
import { imageSource, remoteVideoSource } from '@/lib/media-source'
import { hideTile, measureTile, type Rect, takeOrigin } from '@/lib/viewer-transition'
import { StatusBarCapture } from '../../modules/nav-bar-title'
import { Backdrop, drag, fitted, flyBack, flyHome, flyIn, Flyer, lift, settle, useFlight } from './PhotoFlight'

// A drag this far down the screen, or this fast, closes the viewer when let go of.
/** Between two photos as they pass, as Photos leaves it. */
const PAGE_GAP = 40
const CLOSE_DISTANCE = 0.08
const CLOSE_VELOCITY = 800

/** Photos' title capsule: the day over the time, on glass. */
function TitleCapsule({ asset }: { asset: GridAsset }) {
  return (
    <GlassView style={styles.capsule} glassEffectStyle="regular">
      <Text style={styles.day}>{dayTitle(asset.created)}</Text>
      <Text style={styles.time}>{timeTitle(asset.created)}</Text>
    </GlassView>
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
}: PageProps & { onTap: () => void; onZoom: (zoomed: boolean) => void }) {
  const { width: w, height: h } = fitted(asset, { width, height })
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
      <Pressable onPress={onTap} style={[styles.page, { width, height }]}>
        <Image source={imageSource(asset.id)} style={{ width: w, height: h }} contentFit="contain" onLoad={onReady} />
      </Pressable>
    </ScrollView>
  )
}

function VideoPage({ asset, width, height, onReady, active }: PageProps & { active: boolean }) {
  // AVPlayer can't read a ph:// URL; the asset's file is asked for once the page is reached. A
  // video only on the server streams from it.
  const remote = useMemo(() => remoteVideoSource(asset.id), [asset.id])
  const [uri, setUri] = useState<string | null>(null)
  useEffect(() => {
    if (isRemote(asset.id)) return
    let live = true
    new Asset(asset.id)
      .getUri()
      .then((u) => live && setUri(u))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [asset.id])
  const player = useVideoPlayer(remote ?? uri)
  useEffect(() => {
    if (!active) player.pause()
  }, [active, player])
  useEffect(() => {
    if (uri || remote) onReady?.()
  }, [uri, remote, onReady])
  if (!uri && !remote) {
    const { width: w, height: h } = fitted(asset, { width, height })
    return (
      <View style={[styles.page, { width, height }]}>
        <Image source={imageSource(asset.id)} style={{ width: w, height: h }} contentFit="contain" onLoad={onReady} />
      </View>
    )
  }
  return <VideoView player={player} style={{ width, height }} contentFit="contain" nativeControls />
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
  const root = useRef<ComponentRef<typeof View>>(null)
  const started = useRef(false)
  const flown = useRef(false)
  const pageReady = useRef(false)
  const handedOver = useRef(false)
  const closing = useRef(false)
  const home = useRef<Promise<Rect | null> | null>(null)
  const f = useFlight()
  const current = assets[index] ?? findAsset(id)

  useEffect(() => {
    if (!page || !current) return
    f.rest.value = fitted(current, page)
    f.pageHeight.value = page.height
    if (started.current && !closing.current) hideTile(current.id)
  }, [page, current, f])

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
  }, [page, current, f])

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
  const panConfig = useMemo(
    () => ({
      enabled: settled && !zoomed,
      activeOffsetY: [-10, 10] as [number, number],
      failOffsetX: [-15, 15] as [number, number],
      onActivate: () => {
        'worklet'
        lift(f)
        runOnJS(beginDrag)()
      },
      onUpdate: (e: { translationX: number; translationY: number }) => {
        'worklet'
        drag(f, e.translationX, e.translationY)
      },
      onDeactivate: (e: { canceled: boolean; translationY: number; velocityY: number }) => {
        'worklet'
        const away =
          !e.canceled &&
          e.translationY > 0 &&
          (e.translationY > CLOSE_DISTANCE * f.pageHeight.value || e.velocityY > CLOSE_VELOCITY)
        if (away) {
          runOnJS(close)()
        } else {
          flyBack(f)
          runOnJS(endDrag)()
        }
      },
    }),
    [settled, zoomed, f, beginDrag, close, endDrag],
  )
  const pan = usePanGesture(panConfig)

  const pagesStyle = useAnimatedStyle(() => ({ opacity: f.pages.value }))

  if (!current) return null

  const showInfo = () => {
    const lines = [
      `${dayTitle(current.created)}, ${timeTitle(current.created)}`,
      `${current.width} × ${current.height}`,
      current.video ? `Video, ${duration(current.duration)}` : current.live ? 'Live Photo' : 'Photo',
    ]
    Alert.alert('Info', lines.join('\n'))
  }

  const inTrash = list.scope.kind === 'trash'
  const remove = async () => {
    if (!(await (inTrash ? recoverAssets([current.id]) : deleteAssets([current.id])))) return
    if (assets.length <= 1) {
      hideTile(null)
      router.back()
    } else {
      setIndex((i) => Math.min(i, assets.length - 2))
    }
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
          headerTitle: () => <TitleCapsule asset={current} />,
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
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More" disabled={!onPhone}>
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction icon="doc.on.doc" onPress={() => copyAsset(current.id)}>
                Copy
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon="plus.square.on.square" onPress={() => duplicateAsset(current.id)}>
                Duplicate
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.Menu title="Add to Album" icon="rectangle.stack.badge.plus">
                {albums.map((album) => (
                  <Stack.Toolbar.MenuAction key={album.id} onPress={() => addToAlbum(current.id, album.id)}>
                    {album.title}
                  </Stack.Toolbar.MenuAction>
                ))}
              </Stack.Toolbar.Menu>
            </Stack.Toolbar.Menu>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      )}
      {bars && inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button onPress={remove}>Recover</Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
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
          <Stack.Toolbar.Button icon="info.circle" accessibilityLabel="Info" onPress={showInfo} />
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
                style={{ width: page.width + PAGE_GAP }}
                data={assets}
                horizontal
                pagingEnabled
                directionalLockEnabled
                initialScrollIndex={start}
                getItemLayout={(_, i) => ({ length: page.width + PAGE_GAP, offset: (page.width + PAGE_GAP) * i, index: i })}
                keyExtractor={(a) => a.id}
                extraData={`${index}:${page.width}:${page.height}`}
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
                        <VideoPage asset={item} width={page.width} height={page.height} onReady={onReady} active={i === index} />
                      ) : (
                        <PhotoPage
                          asset={item}
                          width={page.width}
                          height={page.height}
                          onReady={onReady}
                          onTap={() => setControls((c) => !c)}
                          onZoom={i === index ? setZoomed : ignore}
                        />
                      )}
                    </View>
                  )
                }}
              />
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
  page: { alignItems: 'center', justifyContent: 'center' },
  capsule: { paddingHorizontal: 46, paddingVertical: 6, borderRadius: 999, alignItems: 'center' },
  day: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
  time: { color: PlatformColor('label'), fontSize: 12 },
})
