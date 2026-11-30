import { Image } from 'expo-image'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { usePinchGesture } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { type Geometry, radiusFor } from '@/lib/grid-levels'
import { layerTransform, planZoom, positionOf, rubber, weightOf, type ZoomPlan } from '@/lib/grid-zoom-math'
import type { GridAsset } from '@/lib/library'
import { GridSnapshot } from '../../modules/imagery-media'

// Measured off Photos: let go, the grid settles on a density without overshooting it.
const SETTLE = { duration: 380, dampingRatio: 1 }
// A pinch let go of this fast (scale per second) goes on to the next density in its direction.
const FLICK = 0.6
// Once the list is under the settled layer, the layer goes this quickly, hiding any seam.
const REVEAL_MS = 120

interface Inputs {
  assets: readonly GridAsset[]
  levels: readonly Geometry[]
  level: number
  width: number
  height: number
  aspectRatio: boolean
  enabled: boolean
  /** Called with the density a pinch settled on, when it isn't the one shown. */
  onLevel: (level: number) => void
}

interface Zoom {
  active: SharedValue<number>
  size: SharedValue<number>
  fx: SharedValue<number>
  fy: SharedValue<number>
  qx: SharedValue<number[]>
  qy: SharedValue<number[]>
  tiles: SharedValue<number[]>
  base: SharedValue<number>
  cx: SharedValue<number>
  cy: SharedValue<number>
  hold: SharedValue<number>
  holdOpacity: SharedValue<number>
}

function useLayerStyle(level: number, zoom: Zoom) {
  return useAnimatedStyle(() => {
    const tiles = zoom.tiles.value
    const holding = zoom.hold.value
    const shown = holding >= 0 ? (holding === level ? zoom.holdOpacity.value : 0) : weightOf(level, zoom.size.value, tiles)
    const t = layerTransform(
      zoom.size.value / tiles[level]!,
      { x: zoom.fx.value, y: zoom.fy.value },
      { x: zoom.qx.value[level]!, y: zoom.qy.value[level]! },
      { x: zoom.cx.value, y: zoom.cy.value },
    )
    return { opacity: shown, transform: [{ translateX: t.tx }, { translateY: t.ty }, { scale: t.scale }] }
  })
}

/** The density the pinch starts on: the list's own picture, taken as the pinch begins. */
function SnapshotLayer({ level, capture, zoom }: { level: number; capture: number; zoom: Zoom }) {
  const style = useLayerStyle(level, zoom)
  if (!GridSnapshot) return null
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      <GridSnapshot capture={capture} style={StyleSheet.absoluteFill} />
    </Animated.View>
  )
}

/** A density as a still picture of its tiles, drawn at the offset the plan gave it. */
function LevelLayer({ level, inputs, plan, zoom }: { level: number; inputs: Inputs; plan: ZoomPlan; zoom: Zoom }) {
  const geometry = inputs.levels[level]!
  const offset = plan.offsets[level]!
  const [first, last] = plan.rows[level]!
  const style = useLayerStyle(level, zoom)
  const radius = radiusFor(geometry.columns)
  const tiles = []
  for (let row = first; row <= last; row++) {
    for (let column = 0; column < geometry.columns; column++) {
      const asset = inputs.assets[row * geometry.columns + column]
      if (!asset) break
      tiles.push(
        <Image
          key={asset.id}
          source={{ uri: asset.id }}
          recyclingKey={asset.id}
          contentFit={inputs.aspectRatio ? 'contain' : 'cover'}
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
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      {tiles}
    </Animated.View>
  )
}

/**
 * The grid's pinch, as Photos draws it. While it runs, every density involved is a still layer of
 * its tiles, each scaled so the photo under the fingers stays under them at the same tile size,
 * and the two the pinch is between crossfade. The list steps aside for it. Settled on another
 * density, that layer holds the picture while the list is put on that density at the layer's offset
 * underneath, and goes once the list is there.
 */
export function useGridZoom(inputs: Inputs) {
  const { levels, level, width, height } = inputs
  const zoom: Zoom = {
    active: useSharedValue(0),
    size: useSharedValue(1),
    fx: useSharedValue(0),
    fy: useSharedValue(0),
    qx: useSharedValue<number[]>([]),
    qy: useSharedValue<number[]>([]),
    tiles: useSharedValue<number[]>([]),
    base: useSharedValue(0),
    cx: useSharedValue(0),
    cy: useSharedValue(0),
    hold: useSharedValue(-1),
    holdOpacity: useSharedValue(1),
  }
  const offset = useRef(0)
  const insets = useRef({ top: 0, bottom: 0 })
  const footer = useRef(0)
  const [plan, setPlan] = useState<ZoomPlan | null>(null)
  const planRef = useRef<ZoomPlan | null>(null)
  const [mounted, setMounted] = useState<readonly number[]>([])
  const [holding, setHolding] = useState(false)
  const [capture, setCapture] = useState(0)
  const settling = useRef<{ offset: number; scrolled: boolean } | null>(null)
  const list = useRef<{ getNativeScrollRef(): { scrollTo(o: { x: number; y: number; animated: boolean }): void } } | null>(null)
  const onLevelRef = useRef(inputs.onLevel)
  useEffect(() => {
    onLevelRef.current = inputs.onLevel
  }, [inputs.onLevel])

  const tiles = useMemo(() => levels.map((g) => g.tile), [levels])
  useEffect(() => {
    zoom.tiles.value = tiles
    zoom.base.value = level
    zoom.cx.value = width / 2
    zoom.cy.value = height / 2
  }, [tiles, level, width, height, zoom.tiles, zoom.base, zoom.cx, zoom.cy])

  const begin = useCallback(
    (fx: number, fy: number) => {
      if (inputs.assets.length === 0 || !levels[level]) return
      const next = planZoom({
        levels: levels as Geometry[],
        base: level,
        count: inputs.assets.length,
        focal: { x: fx, y: fy },
        offset: offset.current,
        height,
        insetTop: insets.current.top,
        insetBottom: insets.current.bottom,
        footer: footer.current,
      })
      zoom.qx.value = next.anchors.map((a) => a.x)
      zoom.qy.value = next.anchors.map((a) => a.y)
      planRef.current = next
      setPlan(next)
      setCapture((n) => n + 1)
      // The density the pinch starts on is the list's picture, where one can be taken.
      setMounted([level - 1, level + 1, ...(GridSnapshot ? [] : [level])].filter((j) => j >= 0 && j < levels.length))
    },
    [levels, level, height, inputs.assets.length, zoom.qx, zoom.qy],
  )

  const reset = useCallback(() => {
    zoom.active.value = 0
    zoom.hold.value = -1
    zoom.holdOpacity.value = 1
    settling.current = null
    planRef.current = null
    setPlan(null)
    setMounted([])
    setHolding(false)
  }, [zoom.active, zoom.hold, zoom.holdOpacity])

  const settled = useCallback(
    (target: number) => {
      const current = planRef.current
      if (!current || target === current.base) {
        reset()
        return
      }
      zoom.hold.value = target
      settling.current = { offset: current.offsets[target]!, scrolled: false }
      setHolding(true)
      onLevelRef.current(target)
    },
    [reset, zoom.hold],
  )

  const reveal = useCallback(() => {
    zoom.holdOpacity.value = withTiming(0, { duration: REVEAL_MS }, (done) => {
      if (done) runOnJS(reset)()
    })
  }, [reset, zoom.holdOpacity])

  // The list on its new density is ready: scroll it under the layer, and when it is there (a scroll
  // event at that offset says so), let the layer go. A list that never gets there still gives way.
  const onListLoad = useCallback(() => {
    const pending = settling.current
    if (!pending) return
    const scroll = () => list.current?.getNativeScrollRef().scrollTo({ x: 0, y: pending.offset, animated: false })
    scroll()
    setTimeout(() => settling.current === pending && !pending.scrolled && scroll(), 300)
    setTimeout(() => settling.current === pending && reveal(), 1200)
  }, [reveal])

  const onListScroll = useCallback(
    (y: number) => {
      offset.current = y
      const pending = settling.current
      if (!pending || pending.scrolled || Math.abs(y - pending.offset) > 1) return
      pending.scrolled = true
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(reveal, 60)))
    },
    [reveal],
  )

  const mount = useCallback(
    (i: number) => {
      setMounted((current) => {
        const base = planRef.current?.base
        const snapshot = GridSnapshot ? base : -1
        const want = [i - 1, i, i + 1, i + 2].filter((j) => j >= 0 && j < levels.length && j !== snapshot)
        return want.every((j) => current.includes(j)) ? current : [...new Set([...current, ...want])]
      })
    },
    [levels.length],
  )

  useAnimatedReaction(
    () => (zoom.active.value ? Math.floor(positionOf(zoom.size.value, zoom.tiles.value)) : -1),
    (now, before) => {
      if (now >= 0 && now !== before) runOnJS(mount)(now)
    },
  )

  // Kept between renders: the handler takes a new config as a new gesture, which dropped a pinch
  // that re-rendered on its way.
  const config = useMemo(
    () => ({
      enabled: inputs.enabled && width > 0,
      onActivate: (e: { focalX: number; focalY: number }) => {
        'worklet'
        const tiles = zoom.tiles.value
        zoom.active.value = 1
        zoom.hold.value = -1
        zoom.fx.value = e.focalX
        zoom.fy.value = e.focalY
        zoom.qx.value = tiles.map(() => e.focalX)
        zoom.qy.value = tiles.map(() => e.focalY)
        zoom.size.value = tiles[zoom.base.value]!
        runOnJS(begin)(e.focalX, e.focalY)
      },
      // Scaled about where the pinch began, as Photos does: moving the fingers doesn't move the grid.
      onUpdate: (e: { scale: number }) => {
        'worklet'
        const tiles = zoom.tiles.value
        zoom.size.value = rubber(tiles[zoom.base.value]! * e.scale, tiles)
      },
      onDeactivate: (e: { velocity: number }) => {
        'worklet'
        const tiles = zoom.tiles.value
        const position = positionOf(zoom.size.value, tiles)
        let target = Math.round(position)
        // Shrinking is toward the denser grids, the higher densities.
        if (e.velocity < -FLICK) target = Math.ceil(position - 0.001)
        if (e.velocity > FLICK) target = Math.floor(position + 0.001)
        target = Math.min(tiles.length - 1, Math.max(0, target))
        const finished = (ok?: boolean) => {
          'worklet'
          if (ok) runOnJS(settled)(target)
        }
        zoom.fx.value = withSpring(zoom.qx.value[target]!, SETTLE)
        zoom.fy.value = withSpring(zoom.qy.value[target]!, SETTLE)
        zoom.size.value = withSpring(tiles[target]!, SETTLE, finished)
      },
    }),
    // The shared values never change, so only what the callbacks call into and the switch count.
    [inputs.enabled, width > 0, begin, settled],
  )
  const gesture = usePinchGesture(config)

  const layers = plan && (
    <>
      {GridSnapshot && <SnapshotLayer key={`snapshot:${plan.base}`} level={plan.base} capture={capture} zoom={zoom} />}
      {mounted.map((j) => (
        <LevelLayer key={`${plan.base}:${j}`} level={j} inputs={inputs} plan={plan} zoom={zoom} />
      ))}
    </>
  )

  return {
    gesture,
    layers,
    /** While a pinch runs the list steps aside for the layers, the one it started on among them; once
     *  it settles, the list is back underneath the layer that holds the picture. */
    zooming: plan !== null && !holding,
    list,
    onListScroll,
    onListLoad,
    onInsets: useCallback((top: number, bottom: number) => {
      insets.current = { top, bottom }
    }, []),
    onFooterHeight: useCallback((h: number) => {
      footer.current = h
    }, []),
  }
}

/**
 * The bars' and the home indicator's overlap with the grid, which is where the list's content stops
 * at either end: a provider of its own measures its own view, not the window.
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
