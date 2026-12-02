import { Image } from 'expo-image'
import { imageSource } from '@/lib/media-source'
import { useEffect } from 'react'
import { PlatformColor, StyleSheet } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated'
import type { GridAsset } from '@/lib/library'
import type { Rect } from '@/lib/viewer-transition'

// Measured off Photos opening a photo, frame by frame: the photo's flight fits a 220ms ease-out
// cubic almost exactly, and its backdrop fades in over 150ms from 40ms in.
const OPEN = { duration: 220, easing: Easing.out(Easing.cubic) }
const BACKDROP_IN = { duration: 150, easing: Easing.out(Easing.quad) }
const BACKDROP_IN_DELAY = 40
const BACKDROP_OUT = { duration: 250, easing: Easing.out(Easing.quad) }
// Critically damped, as everything in Photos' flights is: nothing overshoots its tile.
const LAND = { duration: 420, dampingRatio: 1 }
const RETURN = { duration: 300, dampingRatio: 1 }
// Photos' drag: the photo is about 5% smaller 12% of the screen down, and the backdrop a third
// gone 16% down.
const DRAG_SHRINK = 0.45
const DRAG_MIN_SCALE = 0.5
const DRAG_FADE_SPAN = 0.25

/** The picture's own frame on a page: as large as fits, centred. */
export function fitted(asset: GridAsset, page: { width: number; height: number }): Rect {
  const ratio = asset.width / asset.height
  const width = ratio > page.width / page.height ? page.width : page.height * ratio
  const height = width / ratio
  return { x: (page.width - width) / 2, y: (page.height - height) / 2, width, height }
}

/**
 * The state of Photos' move between a tile and the viewer, on the UI thread. While it runs the
 * pages are hidden and a copy of the photo flies in their place: its frame (`x`, `y`, `w`, `h`)
 * goes between the tile's and the photo's resting frame (`rest`), and the picture always covers
 * it, so the tile's square crop opens out into the whole photo and closes back into it.
 */
export interface Flight {
  x: SharedValue<number>
  y: SharedValue<number>
  w: SharedValue<number>
  h: SharedValue<number>
  rest: SharedValue<Rect>
  pageHeight: SharedValue<number>
  backdrop: SharedValue<number>
  flyer: SharedValue<number>
  pages: SharedValue<number>
}

export function useFlight(): Flight {
  return {
    x: useSharedValue(0),
    y: useSharedValue(0),
    w: useSharedValue(1),
    h: useSharedValue(1),
    rest: useSharedValue<Rect>({ x: 0, y: 0, width: 1, height: 1 }),
    pageHeight: useSharedValue(1),
    backdrop: useSharedValue(0),
    flyer: useSharedValue(0),
    pages: useSharedValue(0),
  }
}

function place(f: Flight, r: Rect) {
  'worklet'
  cancelAnimation(f.x)
  cancelAnimation(f.y)
  cancelAnimation(f.w)
  cancelAnimation(f.h)
  f.x.value = r.x
  f.y.value = r.y
  f.w.value = r.width
  f.h.value = r.height
}

/** Hands over from the copy to the pages, in one frame. */
export function settle(f: Flight) {
  'worklet'
  f.pages.value = 1
  f.flyer.value = 0
}

/** Out of the tile (or, with none, faded in where it rests) and on to the photo's resting frame. */
export function flyIn(f: Flight, from: Rect | null, done: () => void) {
  'worklet'
  const to = f.rest.value
  const finished = (ok?: boolean) => {
    'worklet'
    if (ok) runOnJS(done)()
  }
  f.pages.value = 0
  if (from) {
    place(f, from)
    f.flyer.value = 1
    f.x.value = withTiming(to.x, OPEN)
    f.y.value = withTiming(to.y, OPEN)
    f.h.value = withTiming(to.height, OPEN)
    f.w.value = withTiming(to.width, OPEN, finished)
  } else {
    place(f, to)
    f.flyer.value = withTiming(1, BACKDROP_IN, finished)
  }
  f.backdrop.value = withDelay(BACKDROP_IN_DELAY, withTiming(1, BACKDROP_IN))
}

/** Takes the photo off the pages, where it rests, for a drag or a close. */
export function lift(f: Flight) {
  'worklet'
  if (f.flyer.value === 1 && f.pages.value === 0) return
  place(f, f.rest.value)
  f.flyer.value = 1
  f.pages.value = 0
}

/** The photo under the finger: following it, smaller the further down it goes, the backdrop fading. */
export function drag(f: Flight, dx: number, dy: number) {
  'worklet'
  const rest = f.rest.value
  const height = f.pageHeight.value
  const down = Math.max(0, dy)
  const scale = Math.max(DRAG_MIN_SCALE, 1 - (DRAG_SHRINK * down) / height)
  const w = rest.width * scale
  const h = rest.height * scale
  f.x.value = rest.x + rest.width / 2 + dx - w / 2
  f.y.value = rest.y + rest.height / 2 + dy - h / 2
  f.w.value = w
  f.h.value = h
  f.backdrop.value = Math.min(1, Math.max(0, 1 - down / (DRAG_FADE_SPAN * height)))
}

/** A drag let go of short of closing: back to rest, and the pages again. */
export function flyBack(f: Flight, landed: () => void) {
  'worklet'
  const to = f.rest.value
  const finished = (ok?: boolean) => {
    'worklet'
    if (!ok) return
    settle(f)
    runOnJS(landed)()
  }
  f.x.value = withSpring(to.x, RETURN)
  f.y.value = withSpring(to.y, RETURN)
  f.h.value = withSpring(to.height, RETURN)
  f.w.value = withSpring(to.width, RETURN, finished)
  f.backdrop.value = withTiming(1, BACKDROP_IN)
}

/** Into the tile, or, where the grid has none on screen, shrinking a little as it fades. */
export function flyHome(f: Flight, tile: Rect | null, done: () => void) {
  'worklet'
  const finished = (ok?: boolean) => {
    'worklet'
    if (ok) runOnJS(done)()
  }
  if (tile) {
    f.x.value = withSpring(tile.x, LAND)
    f.y.value = withSpring(tile.y, LAND)
    f.h.value = withSpring(tile.height, LAND)
    f.w.value = withSpring(tile.width, LAND, finished)
  } else {
    const scale = 0.85
    const w = f.w.value * scale
    const h = f.h.value * scale
    f.x.value = withTiming(f.x.value + (f.w.value - w) / 2, BACKDROP_OUT)
    f.y.value = withTiming(f.y.value + (f.h.value - h) / 2, BACKDROP_OUT)
    f.w.value = withTiming(w, BACKDROP_OUT)
    f.h.value = withTiming(h, BACKDROP_OUT)
    f.flyer.value = withTiming(0, BACKDROP_OUT, finished)
  }
  f.backdrop.value = withTiming(0, BACKDROP_OUT)
}

/**
 * The flying copy. It is laid out at the photo's resting frame and moved there by transforms only:
 * the frame is scaled to the flight's, each axis on its own, and the picture inside scaled back so
 * that it keeps its shape and covers the frame.
 */
export function Flyer({ f, asset, onReady }: { f: Flight; asset: GridAsset; onReady?: () => void }) {
  const frame = useAnimatedStyle(() => {
    const rest = f.rest.value
    const sx = f.w.value / rest.width
    const sy = f.h.value / rest.height
    return {
      opacity: f.flyer.value,
      left: rest.x,
      top: rest.y,
      width: rest.width,
      height: rest.height,
      transform: [
        { translateX: f.x.value + f.w.value / 2 - (rest.x + rest.width / 2) },
        { translateY: f.y.value + f.h.value / 2 - (rest.y + rest.height / 2) },
        { scaleX: sx },
        { scaleY: sy },
      ],
    }
  })
  const picture = useAnimatedStyle(() => {
    const rest = f.rest.value
    const sx = f.w.value / rest.width
    const sy = f.h.value / rest.height
    const cover = Math.max(sx, sy)
    return { transform: [{ scaleX: cover / sx }, { scaleY: cover / sy }] }
  })
  return (
    <Animated.View pointerEvents="none" style={[styles.flyer, frame]}>
      <Animated.View style={[StyleSheet.absoluteFill, picture]}>
        <Image source={imageSource(asset.id)} style={StyleSheet.absoluteFill} contentFit="cover" onLoad={onReady} />
      </Animated.View>
    </Animated.View>
  )
}

/**
 * The viewer's background, one layer the whole screen over, fading with the flight as Photos'
 * does. The system's background while the controls are up, and black while they are hidden.
 */
export function Backdrop({ f, chrome }: { f: Flight; chrome: boolean }) {
  const dark = useSharedValue(chrome ? 0 : 1)
  useEffect(() => {
    dark.value = withTiming(chrome ? 0 : 1, { duration: 200 })
  }, [chrome, dark])
  const base = useAnimatedStyle(() => ({ opacity: f.backdrop.value }))
  const black = useAnimatedStyle(() => ({ opacity: dark.value }))
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop, base]}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.black, black]} />
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  flyer: { position: 'absolute', overflow: 'hidden' },
  backdrop: { backgroundColor: PlatformColor('systemBackground') },
  black: { backgroundColor: 'black' },
})
