import * as Haptics from 'expo-haptics'
import { Image } from 'expo-image'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  runOnJS,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import type { GridAsset } from '@/lib/library'
import { imageSource } from '@/lib/media-source'
import { ScrollTicker } from '../../modules/imagery-media'

/** Photos' filmstrip, measured off its viewer: narrow crops a little apart; the photo in focus at
 *  its own shape, square at least, with room either side. */
const HEIGHT = 30
const WIDTH = 20
const GAP = 3
const SLOT = WIDTH + GAP
const MARGIN = 12
const RADIUS = 3.5
/** Thumbnails drawn beyond what the strip shows, either side of the photo in focus. */
const BEYOND = 12
const SETTLE = { duration: 260, easing: Easing.out(Easing.cubic) }
const COLLAPSE = { duration: 150, easing: Easing.out(Easing.quad) }

function focusWidth(asset: GridAsset | undefined): number {
  const aspect = asset && asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1
  return HEIGHT * Math.min(2, Math.max(1, aspect))
}

/**
 * Where a thumbnail is drawn: shifted aside by the photos opening out beside it, and as wide as it
 * has opened itself. The focus passes from `from` to `to` as `t` runs from 0 to 1, and `open` says
 * how far focus opens a photo at all (none while the strip is being dragged).
 */
function placeOf(i: number, from: number, to: number, fromWidth: number, toWidth: number, t: number, open: number) {
  'worklet'
  const moving = from !== to
  const fromShare = moving ? (1 - t) * open : 0
  const toShare = (moving ? t : 1) * open
  const fromExtra = (fromWidth + 2 * MARGIN - SLOT) * fromShare
  const toExtra = (toWidth + 2 * MARGIN - SLOT) * toShare
  let shift = 0
  if (moving) shift += i > from ? fromExtra / 2 : i < from ? -fromExtra / 2 : 0
  shift += i > to ? toExtra / 2 : i < to ? -toExtra / 2 : 0
  const width =
    i === to ? WIDTH + (toWidth - WIDTH) * toShare : moving && i === from ? WIDTH + (fromWidth - WIDTH) * fromShare : WIDTH
  return { shift, width }
}

interface Focus {
  from: SharedValue<number>
  to: SharedValue<number>
  fromWidth: SharedValue<number>
  toWidth: SharedValue<number>
  t: SharedValue<number>
  open: SharedValue<number>
}

const Thumb = memo(function Thumb({
  asset,
  index,
  left,
  focus,
  onPress,
}: {
  asset: GridAsset
  index: number
  left: number
  focus: Focus
  onPress: (index: number) => void
}) {
  const { from, to, fromWidth, toWidth, t, open } = focus
  const slot = useAnimatedStyle(() => ({
    transform: [
      { translateX: placeOf(index, from.value, to.value, fromWidth.value, toWidth.value, t.value, open.value).shift },
    ],
  }))
  const frame = useAnimatedStyle(() => ({
    width: placeOf(index, from.value, to.value, fromWidth.value, toWidth.value, t.value, open.value).width,
  }))
  return (
    <Animated.View style={[styles.slot, { left }, slot]}>
      <Pressable onPress={() => onPress(index)} style={styles.press} accessibilityRole="button">
        <Animated.View style={[styles.frame, frame]}>
          <Image source={imageSource(asset.id)} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={asset.id} />
        </Animated.View>
      </Pressable>
    </Animated.View>
  )
})

/**
 * The strip of the list's photos along the bottom of the viewer, as Photos draws it. Every photo
 * has the same slot, so the strip scrolls by index alone, draws only the thumbnails around the
 * photo in focus, and keeps that photo in its middle. Dragged, the photos close up to a row of
 * equal crops and the viewer follows the one passing the middle, with a tick for each; let go, the
 * one in the middle opens out to its own shape and pushes the rest aside, still centred. A new
 * photo in the viewer hands the opening over to it as the strip moves along.
 */
export function Filmstrip({
  assets,
  index,
  onScrub,
}: {
  assets: GridAsset[]
  index: number
  onScrub: (index: number) => void
}) {
  const strip = useAnimatedRef<Animated.ScrollView>()
  const [width, setWidth] = useState(0)
  // The photo the strip is on, so the viewer catching up with a drag doesn't start a hand-over.
  const shown = useRef(index)
  const last = assets.length - 1
  const pad = Math.max(0, width / 2 - SLOT / 2)

  const from = useSharedValue(index)
  const to = useSharedValue(index)
  const fromWidth = useSharedValue(focusWidth(assets[index]))
  const toWidth = useSharedValue(focusWidth(assets[index]))
  const t = useSharedValue(1)
  const open = useSharedValue(1)
  const dragging = useSharedValue(false)
  const handing = useSharedValue(false)
  const passed = useSharedValue(index)
  const [focus] = useState<Focus>(() => ({ from, to, fromWidth, toWidth, t, open }))
  // Where the strip starts, once: a new offset handed to a scroll view moves it there at once.
  const [startOffset] = useState(() => ({ x: index * SLOT, y: 0 }))

  // A photo reached in the viewer: the opening hands over to it while the strip moves along, so the
  // middle of the opening stays in the middle of the strip.
  useEffect(() => {
    if (shown.current === index) return
    const previous = shown.current
    shown.current = index
    if (dragging.value) return
    from.value = previous
    fromWidth.value = focusWidth(assets[previous])
    to.value = index
    toWidth.value = focusWidth(assets[index])
    passed.value = index
    t.value = 0
    handing.value = true
    t.value = withTiming(1, SETTLE, () => {
      handing.value = false
    })
  }, [index, assets, dragging, from, fromWidth, to, toWidth, passed, t, handing])

  useAnimatedReaction(
    () => {
      if (!handing.value) return null
      const a = placeOf(from.value, from.value, to.value, fromWidth.value, toWidth.value, t.value, open.value)
      const b = placeOf(to.value, from.value, to.value, fromWidth.value, toWidth.value, t.value, open.value)
      const start = from.value * SLOT + a.shift
      const end = to.value * SLOT + b.shift
      return start + (end - start) * t.value
    },
    (x) => {
      if (x !== null && !dragging.value) scrollTo(strip, x, 0, false)
    },
  )

  const passedBy = useCallback(
    (i: number) => {
      shown.current = i
      // The native ticker ticks for every photo passed, from the UI thread; this is the fallback.
      if (!ScrollTicker) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      onScrub(i)
    },
    [onScrub],
  )

  const settled = useCallback(
    (i: number) => {
      from.value = i
      to.value = i
      toWidth.value = focusWidth(assets[i])
      t.value = 1
      open.value = withTiming(1, SETTLE)
      if (shown.current !== i) passedBy(i)
    },
    [assets, from, to, toWidth, t, open, passedBy],
  )

  const tap = useCallback(
    (i: number) => {
      if (i === shown.current) return
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      onScrub(i)
    },
    [onScrub],
  )

  const onScroll = useAnimatedScrollHandler({
    onBeginDrag: () => {
      dragging.value = true
      handing.value = false
      // The opening closes up as the finger takes the strip.
      from.value = to.value
      t.value = 1
      open.value = withTiming(0, COLLAPSE)
    },
    onScroll: (e) => {
      if (handing.value) return
      const i = Math.min(last, Math.max(0, Math.round(e.contentOffset.x / SLOT)))
      if (i !== passed.value) {
        passed.value = i
        runOnJS(passedBy)(i)
      }
    },
    onEndDrag: (e) => {
      const x = e.contentOffset.x
      const i = Math.min(last, Math.max(0, Math.round(x / SLOT)))
      const target = (e as { targetContentOffset?: { x: number } }).targetContentOffset?.x
      // Let go on a photo with nowhere to coast to: it opens now, as no coasting will end.
      if (Math.abs((target ?? x) - x) < 0.5 && Math.abs(x - i * SLOT) < 0.5) {
        dragging.value = false
        runOnJS(settled)(i)
      }
    },
    onMomentumEnd: (e) => {
      if (!dragging.value) return
      dragging.value = false
      const i = Math.min(last, Math.max(0, Math.round(e.contentOffset.x / SLOT)))
      runOnJS(settled)(i)
    },
  })

  const reach = Math.ceil(width / SLOT / 2) + BEYOND
  const first = Math.max(0, index - reach)
  const end = Math.min(last, index + reach)
  const thumbs = []
  for (let i = first; i <= end; i++) {
    const asset = assets[i]
    if (asset) thumbs.push(<Thumb key={asset.id} asset={asset} index={i} left={pad + i * SLOT} focus={focus} onPress={tap} />)
  }

  return (
    <View style={styles.strip} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <Animated.ScrollView
          ref={strip}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentOffset={startOffset}
          contentContainerStyle={{ width: pad * 2 + assets.length * SLOT, height: HEIGHT }}
          snapToInterval={SLOT}
          decelerationRate="fast"
          scrollEventThrottle={16}
          onScroll={onScroll}
        >
          {ScrollTicker && <ScrollTicker step={SLOT} style={styles.ticker} />}
          {thumbs}
        </Animated.ScrollView>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  strip: { height: HEIGHT, overflow: 'hidden' },
  slot: { position: 'absolute', top: 0, width: SLOT, height: HEIGHT, alignItems: 'center' },
  press: { width: SLOT, height: HEIGHT, alignItems: 'center' },
  frame: { height: HEIGHT, borderRadius: RADIUS, overflow: 'hidden' },
  ticker: { position: 'absolute', width: 0, height: 0 },
})
