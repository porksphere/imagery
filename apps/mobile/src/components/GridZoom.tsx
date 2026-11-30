import { Image } from 'expo-image'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { usePinchGesture } from 'react-native-gesture-handler'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated'
import { type Geometry, radiusFor } from '@/lib/grid-levels'
import type { GridAsset } from '@/lib/library'

// The pinch, measured off Photos: the grid under the fingers is scaled about them, the next
// density crossfades in at the same tile size, both anchored on the photo the fingers are on, and
// one pinch carries on through the densities. Let go, it settles on the nearest.
const CROSSFADE_FROM = 0.2
const CROSSFADE_TO = 0.8
// Past the first and last densities the grid gives, up to a quarter, and springs back.
const RUBBER = 0.25
const SETTLE = { duration: 380, dampingRatio: 1 }
// A pinch let go of this fast (scale per second) goes on to the next density in its direction.
const FLICK = 0.6

interface Plan {
  base: number
  /** Per level: the scroll offset its layer is drawn at, and the rows it draws. */
  offsets: number[]
  rows: [number, number][]
}

interface Inputs {
  assets: readonly GridAsset[]
  levels: readonly Geometry[]
  level: number
  width: number
  height: number
  aspectRatio: boolean
  enabled: boolean
  /** Called with the level a pinch settled on, other than the one shown. */
  onLevel: (level: number) => void
}

/** Where a pinch stands: the apparent tile size against each density's own. */
function positionOf(size: number, tiles: number[]) {
  'worklet'
  const last = tiles.length - 1
  if (size >= tiles[0]!) return 0
  if (size <= tiles[last]!) return last
  for (let i = 0; i < last; i++) {
    const a = tiles[i]!
    const b = tiles[i + 1]!
    if (size <= a && size >= b) return i + Math.log(a / size) / Math.log(a / b)
  }
  return 0
}

function weightOf(level: number, size: number, tiles: number[]) {
  'worklet'
  const position = positionOf(size, tiles)
  const i = Math.min(Math.floor(position), tiles.length - 1)
  const p = position - i
  const fade = Math.min(1, Math.max(0, (p - CROSSFADE_FROM) / (CROSSFADE_TO - CROSSFADE_FROM)))
  if (level === i) return 1 - fade
  if (level === i + 1) return fade
  return 0
}

function rubber(size: number, tiles: number[]) {
  'worklet'
  const largest = tiles[0]!
  const smallest = tiles[tiles.length - 1]!
  if (size > largest) {
    const over = size / largest - 1
    return largest * (1 + (RUBBER * over) / (1 + over))
  }
  if (size < smallest) {
    const under = smallest / size - 1
    return smallest / (1 + (RUBBER * under) / (1 + under))
  }
  return size
}

/** A density drawn as a still picture of its tiles at the offset the plan gave it. */
function StaticLayer({
  assets,
  geometry,
  offset,
  rows,
  aspectRatio,
  style,
}: {
  assets: readonly GridAsset[]
  geometry: Geometry
  offset: number
  rows: [number, number]
  aspectRatio: boolean
  style: object
}) {
  const radius = radiusFor(geometry.columns)
  const tiles = []
  for (let row = rows[0]; row <= rows[1]; row++) {
    for (let column = 0; column < geometry.columns; column++) {
      const index = row * geometry.columns + column
      const asset = assets[index]
      if (!asset) break
      tiles.push(
        <Image
          key={asset.id}
          source={{ uri: asset.id }}
          recyclingKey={asset.id}
          contentFit={aspectRatio ? 'contain' : 'cover'}
          transition={0}
          style={{
            position: 'absolute',
            left: column * geometry.pitch,
            top: row * geometry.pitch - offset,
            width: geometry.tile,
            height: geometry.tile,
            borderRadius: radius,
          }}
        />,
      )
    }
  }
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.layer, style]}>
      {tiles}
    </Animated.View>
  )
}

function LevelLayer({
  level,
  inputs,
  plan,
  zoom,
}: {
  level: number
  inputs: Inputs
  plan: Plan
  zoom: Zoom
}) {
  const style = useAnimatedStyle(() => {
    const tiles = zoom.tiles.value
    const shown = zoom.hold.value === level ? 1 : zoom.hold.value >= 0 ? 0 : weightOf(level, zoom.size.value, tiles)
    return {
      opacity: zoom.ready.value * shown,
      transform: [
        { translateX: zoom.fx.value },
        { translateY: zoom.fy.value },
        { scale: zoom.size.value / tiles[level]! },
        { translateX: -zoom.qx.value[level]! },
        { translateY: -zoom.qy.value[level]! },
      ],
    }
  })
  return (
    <StaticLayer
      assets={inputs.assets}
      geometry={inputs.levels[level]!}
      offset={plan.offsets[level]!}
      rows={plan.rows[level]!}
      aspectRatio={inputs.aspectRatio}
      style={style}
    />
  )
}

interface Zoom {
  active: SharedValue<number>
  ready: SharedValue<number>
  hold: SharedValue<number>
  size: SharedValue<number>
  fx: SharedValue<number>
  fy: SharedValue<number>
  qx: SharedValue<number[]>
  qy: SharedValue<number[]>
  tiles: SharedValue<number[]>
  base: SharedValue<number>
}

/**
 * The grid's pinch. The list the reader scrolls stays live and is the density the pinch starts
 * from; the others are drawn as still layers over it while the pinch runs. Settled on another, the
 * list is put on that density at the layer's offset under the layer, which then goes.
 */
export function useGridZoom(inputs: Inputs) {
  const { levels, level, width, height } = inputs
  const zoom: Zoom = {
    active: useSharedValue(0),
    ready: useSharedValue(0),
    hold: useSharedValue(-1),
    size: useSharedValue(1),
    fx: useSharedValue(0),
    fy: useSharedValue(0),
    qx: useSharedValue<number[]>([]),
    qy: useSharedValue<number[]>([]),
    tiles: useSharedValue<number[]>([]),
    base: useSharedValue(0),
  }
  const offset = useRef(0)
  const insets = useRef({ top: 0, bottom: 0 })
  const onInsets = useCallback((top: number, bottom: number) => {
    insets.current = { top, bottom }
  }, [])
  const footer = useRef(0)
  const [plan, setPlan] = useState<Plan | null>(null)
  // The gesture's callbacks are made at render; what they read when the pinch ends is kept here.
  const planRef = useRef<Plan | null>(null)
  const onLevelRef = useRef(inputs.onLevel)
  useEffect(() => {
    onLevelRef.current = inputs.onLevel
  }, [inputs.onLevel])
  const [mounted, setMounted] = useState<readonly number[]>([])
  const [zooming, setZooming] = useState(false)
  const settling = useRef<{ level: number; offset: number } | null>(null)
  const list = useRef<{ getNativeScrollRef(): { scrollTo(o: { x: number; y: number; animated: boolean }): void } } | null>(null)

  const tiles = useMemo(() => levels.map((g) => g.tile), [levels])
  useEffect(() => {
    zoom.tiles.value = tiles
    zoom.base.value = level
    if (zoom.active.value === 0) zoom.size.value = tiles[level] ?? 1
  }, [tiles, level, zoom.tiles, zoom.base, zoom.active, zoom.size])

  const begin = useCallback(
    (fx: number, fy: number) => {
      setZooming(true)
      const base = levels[level]
      if (!base || inputs.assets.length === 0) return
      const count = inputs.assets.length
      // The photo under the fingers, and where on it they are.
      const contentY = fy + offset.current
      const row = Math.min(base.rows - 1, Math.max(0, Math.floor(contentY / base.pitch)))
      const column = Math.min(base.columns - 1, Math.max(0, Math.floor(fx / base.pitch)))
      const index = Math.min(count - 1, row * base.columns + column)
      const u = Math.min(1, Math.max(0, (fx - column * base.pitch) / base.tile))
      const v = Math.min(1, Math.max(0, (contentY - row * base.pitch) / base.tile))
      const top = -insets.current.top
      const offsets: number[] = []
      const qx: number[] = []
      const qy: number[] = []
      const rows: [number, number][] = []
      levels.forEach((g, j) => {
        const ax = (index % g.columns) * g.pitch + u * g.tile
        const ay = Math.floor(index / g.columns) * g.pitch + v * g.tile
        const content = g.rows * g.pitch + footer.current
        const bottom = Math.max(top, content + insets.current.bottom - height)
        const at = j === level ? offset.current : Math.min(bottom, Math.max(top, ay - fy))
        offsets.push(at)
        qx.push(j === level ? fx : ax)
        qy.push(j === level ? fy : ay - at)
        // Drawn far enough to fill the screen at the smallest this density is shown, scaled about
        // the fingers.
        const smallest = j < levels.length - 1 ? levels[j + 1]!.tile / g.tile : 1 / (1 + RUBBER)
        const first = Math.floor((ay - fy / smallest) / g.pitch) - 1
        const last = Math.ceil((ay + (height - fy) / smallest) / g.pitch) + 1
        rows.push([Math.max(0, first), Math.min(g.rows - 1, last)])
      })
      zoom.qx.value = qx
      zoom.qy.value = qy
      zoom.ready.value = 1
      const next = { base: level, offsets, rows }
      planRef.current = next
      setPlan(next)
      setMounted([level - 1, level + 1].filter((j) => j >= 0 && j < levels.length))
    },
    [levels, level, height, inputs.assets.length, zoom.qx, zoom.qy, zoom.ready],
  )

  const reset = useCallback(() => {
    zoom.active.value = 0
    zoom.ready.value = 0
    zoom.hold.value = -1
    planRef.current = null
    setPlan(null)
    setMounted([])
    setZooming(false)
  }, [zoom.active, zoom.ready, zoom.hold])

  const settled = useCallback(
    (target: number) => {
      const current = planRef.current
      if (!current || target === current.base) {
        reset()
        return
      }
      // The layer holds the picture while the list is put on its density under it.
      zoom.hold.value = target
      settling.current = { level: target, offset: current.offsets[target]! }
      onLevelRef.current(target)
    },
    [reset, zoom.hold],
  )

  // The list on its new density says it is ready: put it where the layer is, then let the layer go.
  const onListLoad = useCallback(() => {
    const pending = settling.current
    if (!pending) return
    settling.current = null
    list.current?.getNativeScrollRef().scrollTo({ x: 0, y: pending.offset, animated: false })
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(reset, 50)))
  }, [reset])

  const mount = useCallback(
    (i: number) => {
      const base = planRef.current?.base
      setMounted((current) => {
        const want = [i - 1, i, i + 1, i + 2].filter((j) => j >= 0 && j < levels.length && j !== base)
        return want.every((j) => current.includes(j)) ? current : [...new Set([...current, ...want])]
      })
    },
    [levels.length],
  )

  useAnimatedReaction(
    () => (zoom.ready.value ? Math.floor(positionOf(zoom.size.value, zoom.tiles.value)) : -1),
    (now, before) => {
      if (now >= 0 && now !== before) runOnJS(mount)(now)
    },
  )

  const gesture = usePinchGesture({
    enabled: inputs.enabled && width > 0,
    onActivate: (e) => {
      'worklet'
      zoom.active.value = 1
      zoom.ready.value = 0
      zoom.hold.value = -1
      zoom.fx.value = e.focalX
      zoom.fy.value = e.focalY
      const base = zoom.base.value
      zoom.qx.value = zoom.tiles.value.map(() => e.focalX)
      zoom.qy.value = zoom.tiles.value.map(() => e.focalY)
      zoom.size.value = zoom.tiles.value[base]!
      runOnJS(begin)(e.focalX, e.focalY)
    },
    onUpdate: (e) => {
      'worklet'
      const tiles = zoom.tiles.value
      zoom.size.value = rubber(tiles[zoom.base.value]! * e.scale, tiles)
      zoom.fx.value = e.focalX
      zoom.fy.value = e.focalY
    },
    onDeactivate: (e) => {
      'worklet'
      const tiles = zoom.tiles.value
      const last = tiles.length - 1
      let target = zoom.base.value
      if (zoom.ready.value) {
        const position = positionOf(zoom.size.value, tiles)
        target = Math.round(position)
        // Shrinking is toward the denser grids, the higher levels.
        if (e.velocity < -FLICK) target = Math.ceil(position - 0.001)
        if (e.velocity > FLICK) target = Math.floor(position + 0.001)
        target = Math.min(last, Math.max(0, target))
      }
      const finished = (ok?: boolean) => {
        'worklet'
        if (ok) runOnJS(settled)(target)
      }
      zoom.fx.value = withSpring(zoom.qx.value[target]!, SETTLE)
      zoom.fy.value = withSpring(zoom.qy.value[target]!, SETTLE)
      zoom.size.value = withSpring(tiles[target]!, SETTLE, finished)
    },
  })

  // The live list, as the density the pinch started from.
  const liveStyle = useAnimatedStyle(() => {
    if (!zoom.active.value) return { opacity: 1, transform: [] }
    const tiles = zoom.tiles.value
    const base = zoom.base.value
    const shown = zoom.hold.value >= 0 ? 0 : zoom.ready.value ? weightOf(base, zoom.size.value, tiles) : 1
    return {
      opacity: shown,
      transform: [
        { translateX: zoom.fx.value },
        { translateY: zoom.fy.value },
        { scale: zoom.size.value / tiles[base]! },
        { translateX: -zoom.qx.value[base]! },
        { translateY: -zoom.qy.value[base]! },
      ],
    }
  })

  const layers =
    plan &&
    mounted.map((j) => <LevelLayer key={`${plan.base}:${j}`} level={j} inputs={inputs} plan={plan} zoom={zoom} />)

  return {
    gesture,
    liveStyle,
    layers,
    zooming,
    list,
    onListScroll: (y: number) => {
      offset.current = y
    },
    onListLoad,
    onInsets,
    onFooterHeight: (h: number) => {
      footer.current = h
    },
  }
}

const styles = StyleSheet.create({
  layer: { transformOrigin: 'left top' },
})

/**
 * The bars' and the home indicator's overlap with the grid, which is where the list's content
 * stops at either end: a provider of its own measures its own view, not the window.
 */
export function InsetsProbe({ onInsets }: { onInsets: (top: number, bottom: number) => void }) {
  return (
    <SafeAreaProvider style={StyleSheet.absoluteFill} pointerEvents="none">
      <ReportInsets onInsets={onInsets} />
    </SafeAreaProvider>
  )
}

function ReportInsets({ onInsets }: { onInsets: (top: number, bottom: number) => void }) {
  const { top, bottom } = useSafeAreaInsets()
  useEffect(() => onInsets(top, bottom), [top, bottom, onInsets])
  return null
}
