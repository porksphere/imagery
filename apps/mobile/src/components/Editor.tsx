import * as Haptics from 'expo-haptics'
import { GlassView } from 'expo-glass-effect'
import { router, Stack } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ComponentRef, type ComponentType, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Appearance,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { SFSymbol } from 'sf-symbols-typescript'
import { syncDevice } from '@/core/device'
import {
  type Adjustment,
  ADJUSTMENTS,
  cropAspect,
  type CropFrame,
  FILTERS,
  flipped,
  FREE,
  hasColor,
  hasCrop,
  isNeutral,
  NEUTRAL,
  type PhotoEdit,
  readEdit,
  rotated,
  sameEdit,
  type Shape,
  shapeAspect,
  type ShapeName,
  SHAPES,
  shapeStands,
  shapeTitle,
  signed,
  type Size,
  STRAIGHTEN_MAX,
  turnedSize,
  withAdjust,
  withoutColor,
  withoutCrop,
} from '@/core/edit'
import { timelineChanged } from '@/lib/library'
import { photoEdited } from '@/lib/media-source'
import { type EditCanvasProps, type EditCanvasReady, EditCanvasView, ImageryEditor, ScrollTicker } from '../../modules/imagery-media'

type Mode = 'adjust' | 'filters' | 'crop'
type Canvas = ComponentType<EditCanvasProps>

const MODES: { mode: Mode; title: string; symbol: SFSymbol }[] = [
  { mode: 'adjust', title: 'Adjust', symbol: 'dial.low' },
  { mode: 'filters', title: 'Filters', symbol: 'camera.filters' },
  { mode: 'crop', title: 'Crop', symbol: 'crop.rotate' },
]

/** Photos' editing yellow: what is changed, and where a dial stands. */
const YELLOW = '#FFD60A'
const DIM = 'rgba(235,235,245,0.6)'
/** The room the navigation bar takes under the status bar. */
const BAR = 52
const EDGE = 10
/** The modes' capsule, the strip of dials or filters, and the ruler, each across its short side. */
const RAIL = 58
const STRIP = 66
const RULER = 46
const LABEL = 22
/** Everything under the photo, upright: the name, the strip, the ruler and the modes. */
const BELOW = 6 + LABEL + STRIP + RULER + 10 + RAIL + EDGE
const DIAL = 50
const DIAL_SLOT = 64
const TILE = 54
const TILE_SLOT = 62
/** Between a ruler's marks, in points, and how long the line they pass under is. */
const TICK = 8
const NEEDLE = 26
const NO_INSETS = [0, 0, 0, 0]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function degrees(value: number): string {
  if (value === 0) return '0°'
  const size = Math.abs(value)
  return `${value > 0 ? '+' : '−'}${Number.isInteger(size) ? size : size.toFixed(1)}°`
}

/**
 * A strip that scrolls under a fixed middle: what stands there is what is chosen, with a tick as
 * each passes, as Photos' dials and filters are picked. Along the bottom on an upright phone, down
 * the side on one turned over.
 */
function Wheel({
  count,
  selected,
  onSelect,
  onPressSelected,
  slot,
  length,
  vertical,
  render,
}: {
  count: number
  selected: number
  onSelect: (index: number) => void
  onPressSelected?: (index: number) => void
  slot: number
  /** How long the strip is along the way it scrolls: its middle is where the chosen one stands. */
  length: number
  vertical: boolean
  render: (index: number, selected: boolean) => ReactNode
}) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  /** Where the wheel stands, and where it is on its way to when it wasn't a finger that moved it:
   *  what it passes on the way there is not chosen. */
  const at = useRef(selected)
  const target = useRef<number | null>(null)
  const pad = Math.max(0, (length - slot) / 2)
  const [start] = useState(() => (vertical ? { x: 0, y: selected * slot } : { x: selected * slot, y: 0 }))

  const go = useCallback(
    (index: number, animated: boolean) => {
      at.current = index
      target.current = index
      scroll.current?.scrollTo(vertical ? { y: index * slot, animated } : { x: index * slot, animated })
    },
    [slot, vertical],
  )

  useEffect(() => {
    if (at.current !== selected) go(selected, false)
  }, [selected, go])

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = vertical ? e.nativeEvent.contentOffset.y : e.nativeEvent.contentOffset.x
    const index = clamp(Math.round(offset / slot), 0, count - 1)
    if (target.current !== null) {
      if (index === target.current) target.current = null
      return
    }
    if (index === at.current) return
    at.current = index
    if (!ScrollTicker) void Haptics.selectionAsync()
    onSelect(index)
  }

  const press = (index: number) => {
    if (index === at.current) {
      onPressSelected?.(index)
      return
    }
    go(index, true)
    onSelect(index)
  }

  const items = []
  for (let i = 0; i < count; i++) {
    items.push(
      <Pressable
        key={i}
        onPress={() => press(i)}
        style={[styles.slot, vertical ? { width: STRIP, height: slot } : { width: slot, height: STRIP }]}
        accessibilityRole="button"
      >
        {render(i, i === selected)}
      </Pressable>,
    )
  }

  return (
    <ScrollView
      ref={scroll}
      style={styles.fill}
      horizontal={!vertical}
      scrollEnabled={count > 1}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      contentOffset={start}
      contentContainerStyle={vertical ? { paddingVertical: pad } : { paddingHorizontal: pad }}
      snapToInterval={slot}
      decelerationRate="fast"
      scrollEventThrottle={16}
      onScroll={onScroll}
      onScrollBeginDrag={() => (target.current = null)}
      onMomentumScrollEnd={() => (target.current = null)}
    >
      {ScrollTicker && <ScrollTicker step={slot} style={styles.ticker} />}
      {items}
    </ScrollView>
  )
}

/**
 * Photos' ruler: marks that scroll under a fixed line, a dot where nothing is set. `step` is the
 * least it moves by, `tick` what one mark is worth, and every `major`th mark is longer.
 */
function Ruler({
  value,
  min,
  max,
  step,
  tick,
  major,
  onChange,
  length,
  vertical,
}: {
  value: number
  min: number
  max: number
  step: number
  tick: number
  major: number
  onChange: (value: number) => void
  length: number
  vertical: boolean
}) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const at = useRef(value)
  const perUnit = TICK / tick
  const span = (max - min) * perUnit
  const pad = length / 2
  const [start] = useState(() => {
    const offset = (value - min) * perUnit
    return vertical ? { x: 0, y: offset } : { x: offset, y: 0 }
  })

  // Set from outside (a reset, a dial switched off): the ruler goes there, and says nothing of it.
  useEffect(() => {
    if (at.current === value) return
    at.current = value
    const offset = (value - min) * perUnit
    scroll.current?.scrollTo(vertical ? { y: offset, animated: false } : { x: offset, animated: false })
  }, [value, min, perUnit, vertical])

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = vertical ? e.nativeEvent.contentOffset.y : e.nativeEvent.contentOffset.x
    const next = clamp(min + Math.round(offset / (perUnit * step)) * step, min, max)
    if (next === at.current) return
    at.current = next
    onChange(next)
  }

  const marks = useMemo(() => {
    const list = []
    const count = Math.round((max - min) / tick)
    for (let i = 0; i <= count; i++) {
      const worth = min + i * tick
      const long = Math.round(worth / tick) % major === 0
      const size = long ? 16 : 9
      const across = (RULER - size) / 2
      list.push(
        <View
          key={i}
          style={[
            styles.mark,
            long && styles.markLong,
            vertical ? { top: i * TICK - 0.5, left: across, width: size, height: 1 } : { left: i * TICK - 0.5, top: across, width: 1, height: size },
          ]}
        />,
      )
    }
    if (min < 0 && max > 0) {
      const zero = -min * perUnit - 2
      list.push(<View key="zero" style={[styles.zero, vertical ? { top: zero, left: 4 } : { left: zero, top: 4 }]} />)
    }
    return list
  }, [min, max, tick, major, perUnit, vertical])

  return (
    <View style={styles.fill}>
      <ScrollView
        ref={scroll}
        horizontal={!vertical}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentOffset={start}
        contentContainerStyle={vertical ? { paddingVertical: pad } : { paddingHorizontal: pad }}
        scrollEventThrottle={16}
        onScroll={onScroll}
      >
        {ScrollTicker && <ScrollTicker step={TICK} style={styles.ticker} />}
        <View style={vertical ? { height: span, width: RULER } : { width: span, height: RULER }}>{marks}</View>
      </ScrollView>
      <View
        pointerEvents="none"
        style={[
          styles.needle,
          vertical
            ? { top: length / 2 - 1, left: (RULER - NEEDLE) / 2, width: NEEDLE, height: 2 }
            : { left: length / 2 - 1, top: (RULER - NEEDLE) / 2, width: 2, height: NEEDLE },
        ]}
      />
    </View>
  )
}

/**
 * One of Photos' round dials: its symbol in a ring that fills with how far it is turned, clockwise
 * and yellow for more, the other way and white for less. The one chosen shows its number once it
 * is off nothing.
 */
const Dial = memo(function Dial({
  symbol,
  share,
  text,
  selected,
  aside,
}: {
  symbol: SFSymbol
  /** How far it is turned, -1 to 1. */
  share: number
  text: string
  selected: boolean
  /** Its value is set aside: a tap on it brings it back. */
  aside: boolean
}) {
  const part = Math.min(1, Math.abs(share))
  const color = share < 0 ? '#fff' : YELLOW
  return (
    <View style={styles.dial}>
      {/* Two halves, each a window onto a half turned in under it from the other side: the ring's
          filled part, to any angle, without drawing a path. */}
      <View style={[styles.ring, share < 0 && styles.mirrored]}>
        {part > 0 && (
          <View style={styles.rightHalf}>
            <View
              style={[
                styles.sweep,
                { left: -DIAL / 2, backgroundColor: color, transformOrigin: 'right center', transform: [{ rotate: `${Math.min(part, 0.5) * 360}deg` }] },
              ]}
            />
          </View>
        )}
        {part > 0.5 && (
          <View style={styles.leftHalf}>
            <View
              style={[
                styles.sweep,
                { left: DIAL / 2, backgroundColor: color, transformOrigin: 'left center', transform: [{ rotate: `${(part - 0.5) * 360}deg` }] },
              ]}
            />
          </View>
        )}
      </View>
      <View style={styles.face}>
        {selected && part > 0 ? (
          <Text style={[styles.amount, { color }]} numberOfLines={1} adjustsFontSizeToFit>
            {text}
          </Text>
        ) : (
          <SymbolView name={symbol} size={21} tintColor={aside ? 'rgba(235,235,245,0.3)' : selected || part > 0 ? '#fff' : DIM} />
        )}
      </View>
    </View>
  )
})

/** A filter's tile: the photo as the filter would leave it, drawn small by the canvas itself. */
const FilterTile = memo(function FilterTile({
  Canvas,
  assetId,
  edit,
  name,
  selected,
}: {
  Canvas: Canvas
  assetId: string
  /** The edit under the filter: its adjustments, and which way up the photo is. */
  edit: PhotoEdit
  name: string | null
  selected: boolean
}) {
  const shown = useMemo(() => ({ ...edit, filter: name ?? undefined, filterAmount: 100 }), [edit, name])
  return (
    <View style={[styles.tile, selected && styles.tileOn]}>
      <Canvas assetId={assetId} edit={shown} cropToken={0} mode="thumbnail" aspect={0} insets={NO_INSETS} style={styles.tilePicture} />
    </View>
  )
})

/** The modes in their glass capsule, the one in use marked in yellow as Photos marks it. */
const Rail = memo(function Rail({ mode, onMode, vertical }: { mode: Mode; onMode: (mode: Mode) => void; vertical: boolean }) {
  return (
    <View style={[styles.rail, vertical ? styles.railDown : styles.railAcross]}>
      {/* Behind the buttons rather than around them: the glass is a native view of its own. */}
      <GlassView style={[StyleSheet.absoluteFill, styles.railGlass]} glassEffectStyle="regular" colorScheme="dark" />
      {MODES.map((item) => {
        const on = item.mode === mode
        return (
          <Pressable
            key={item.mode}
            onPress={() => onMode(item.mode)}
            style={vertical ? styles.railItemDown : styles.railItemAcross}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityState={{ selected: on }}
          >
            <SymbolView name={item.symbol} size={22} tintColor={on ? '#fff' : DIM} />
            {!vertical && <Text style={[styles.railText, on && styles.railTextOn]}>{item.title}</Text>}
            {on && (
              <SymbolView
                name={vertical ? 'arrowtriangle.right.fill' : 'arrowtriangle.up.fill'}
                size={7}
                tintColor={YELLOW}
                style={vertical ? styles.pointerDown : styles.pointerAcross}
              />
            )}
          </Pressable>
        )
      })}
    </View>
  )
})

/**
 * The navigation bar's part of the editor, as system items: cancel and done at its ends, and
 * between them what the mode adds, Crop's flip, turn and shape. Apart from the rest of the screen,
 * which renders again with every step of a ruler: the bar replaces all its items when any changes.
 */
const Bar = memo(function Bar({
  title,
  mode,
  ready,
  changed,
  busy,
  edited,
  resettable,
  shape,
  onCancel,
  onDone,
  onFlip,
  onRotate,
  onShape,
  onUpright,
  onReset,
  onRevert,
}: {
  title: string
  mode: Mode
  ready: boolean
  changed: boolean
  busy: boolean
  edited: boolean
  resettable: boolean
  shape: Shape
  onCancel: () => void
  onDone: () => void
  onFlip: () => void
  onRotate: () => void
  onShape: (name: ShapeName) => void
  onUpright: (upright: boolean) => void
  onReset: () => void
  onRevert: () => void
}) {
  const cropping = mode === 'crop'
  const idle = ready && !busy
  const stands = shapeStands(shape.name)
  return (
    <>
      <Stack.Screen options={{ title }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" separateBackground disabled={busy} onPress={onCancel} />
        <Stack.Toolbar.Button icon="flip.horizontal" accessibilityLabel="Flip" hidden={!cropping} disabled={!idle} onPress={onFlip} />
        <Stack.Toolbar.Button icon="rotate.left" accessibilityLabel="Rotate" hidden={!cropping} disabled={!idle} onPress={onRotate} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon="aspectratio" accessibilityLabel="Aspect Ratio" hidden={!cropping} disabled={!idle}>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction icon="rectangle.portrait" isOn={stands && shape.upright} disabled={!stands} onPress={() => onUpright(true)}>
              Vertical
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon="rectangle" isOn={stands && !shape.upright} disabled={!stands} onPress={() => onUpright(false)}>
              Horizontal
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.Menu inline>
            {SHAPES.map((entry) => (
              <Stack.Toolbar.MenuAction key={entry.name} isOn={shape.name === entry.name} onPress={() => onShape(entry.name)}>
                {shapeTitle(entry.name, shape.upright)}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More" disabled={!idle}>
          <Stack.Toolbar.MenuAction icon="arrow.counterclockwise" disabled={!resettable} onPress={onReset}>
            {cropping ? 'Reset Crop' : mode === 'filters' ? 'Reset Filter' : 'Reset Adjustments'}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="arrow.uturn.backward" destructive hidden={!edited} onPress={onRevert}>
            Revert to Original
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button
          icon="checkmark"
          accessibilityLabel="Done"
          variant="prominent"
          tintColor={YELLOW}
          separateBackground
          disabled={!idle || !changed}
          onPress={onDone}
        />
      </Stack.Toolbar>
    </>
  )
})

interface Opened {
  /** The size of the copy the canvas draws from, upright. */
  size: Size
  edited: boolean
  /** The edit the photo was opened with: what Done is measured against. */
  start: PhotoEdit
}

function EditorScreen({ id, Canvas, saver }: { id: string; Canvas: Canvas; saver: NonNullable<typeof ImageryEditor> }) {
  const assetId = id.slice('ph://'.length)
  const { width, height } = useWindowDimensions()
  const safe = useSafeAreaInsets()
  const landscape = width > height

  const [opened, setOpened] = useState<Opened | null>(null)
  const [edit, setEdit] = useState<PhotoEdit>(NEUTRAL)
  const [mode, setMode] = useState<Mode>('adjust')
  const [dial, setDial] = useState(0)
  /** Adjustments switched off by a tap on their dial, with what they stood at. */
  const [aside, setAside] = useState<Record<string, number>>({})
  const [shape, setShape] = useState<Shape>(FREE)
  const [cropToken, setCropToken] = useState(0)
  const [busy, setBusy] = useState(false)
  const [comparing, setComparing] = useState(false)

  // What the bar's buttons act on, read when one is pressed: they are made once, so the bar isn't
  // given new ones (and doesn't replace its items) with every step of a ruler.
  const latest = useRef({ edit, opened, aside })
  useEffect(() => {
    latest.current = { edit, opened, aside }
  }, [edit, opened, aside])

  // Photos' editor is dark whatever the phone is set to, and the bar's glass takes the window's
  // appearance, not the screen's.
  useEffect(() => {
    Appearance.setColorScheme('dark')
    return () => Appearance.setColorScheme('auto')
  }, [])

  const leave = useCallback(() => {
    // Before the viewer is back in sight, so it comes back as it was left.
    Appearance.setColorScheme('auto')
    router.back()
  }, [])

  const onReady = useCallback((e: NativeSyntheticEvent<EditCanvasReady>) => {
    const { width, height, edited, edit: saved } = e.nativeEvent
    const start = saved ? readEdit(saved) : NEUTRAL
    setOpened({ size: { width, height }, edited, start })
    setEdit(start)
  }, [])

  const onCrop = useCallback((e: NativeSyntheticEvent<CropFrame>) => {
    const { x, y, width, height } = e.nativeEvent
    setEdit((now) => ({ ...now, crop: { x, y, width, height } }))
  }, [])

  const onFail = useCallback(
    (e: NativeSyntheticEvent<{ message: string }>) => {
      Alert.alert("Couldn't Open the Photo", e.nativeEvent.message, [{ text: 'OK', onPress: leave }])
    },
    [leave],
  )

  const changed = opened !== null && !sameEdit(edit, opened.start)

  /** Saves or reverts, then goes back to the viewer with the photo as it now is. iOS asks the
   *  person before either: on a no, the editor stays as it was. */
  const finish = useCallback(
    async (work: () => Promise<boolean>) => {
      setBusy(true)
      try {
        if (!(await work())) {
          setBusy(false)
          return
        }
        photoEdited(id)
        // The photo's size and whether it is a Live Photo may have changed with its picture.
        await syncDevice()
        timelineChanged()
        leave()
      } catch (error) {
        setBusy(false)
        Alert.alert("Couldn't Save the Edit", error instanceof Error ? error.message : String(error))
      }
    },
    [id, leave],
  )

  const done = useCallback(() => {
    const now = latest.current.edit
    // Everything taken back off a photo edited here before: the original, not a copy of it saved over itself.
    void finish(() => (isNeutral(now) ? saver.revertEdit(assetId) : saver.saveEdit(assetId, now)))
  }, [finish, saver, assetId])

  const revert = useCallback(() => void finish(() => saver.revertEdit(assetId)), [finish, saver, assetId])

  const cancel = useCallback(() => {
    if (!changed) {
      leave()
      return
    }
    Alert.alert('Discard Changes?', undefined, [
      { text: 'Discard Changes', style: 'destructive', onPress: leave },
      { text: 'Keep Editing', style: 'cancel' },
    ])
  }, [changed, leave])

  const flip = useCallback(() => setEdit(flipped), [])
  const rotate = useCallback(() => {
    setEdit(rotated)
    // A shape lying down stands up with the photo.
    setShape((now) => (shapeStands(now.name) ? { ...now, upright: !now.upright } : now))
  }, [])

  const pickShape = useCallback((name: ShapeName) => {
    const { edit: now, opened: photo } = latest.current
    if (!photo) return
    const turned = turnedSize(photo.size, now.turns)
    // Original as the photo stands; any other as the crop does now.
    setShape({ name, upright: name === 'original' ? turned.height > turned.width : cropAspect(now, photo.size) < 1 })
  }, [])
  const setUpright = useCallback((upright: boolean) => setShape((now) => ({ ...now, upright })), [])

  /** Takes back what the mode in use sets, and nothing of the others. */
  const reset = useCallback(() => {
    if (mode === 'crop') {
      setEdit(withoutCrop)
      setShape(FREE)
      setCropToken((token) => token + 1)
    } else if (mode === 'filters') {
      setEdit((now) => ({ ...now, filter: undefined, filterAmount: NEUTRAL.filterAmount }))
    } else {
      setEdit((now) => ({ ...now, adjust: {} }))
      setAside({})
    }
  }, [mode])

  // Letting go may never be heard of where the photo stops being held for another reason.
  const pickMode = useCallback((next: Mode) => {
    setComparing(false)
    setMode(next)
  }, [])

  const adjustment = ADJUSTMENTS[dial] ?? ADJUSTMENTS[0]!
  const setAdjustment = useCallback(
    (value: number) => {
      setEdit((now) => withAdjust(now, adjustment.name, value))
      setAside((now) => {
        if (!(adjustment.name in now)) return now
        const { [adjustment.name]: _, ...rest } = now
        return rest
      })
    },
    [adjustment.name],
  )

  /** A tap on the dial in the middle switches it off, keeping what it stood at, and on again. */
  const toggle = useCallback((index: number) => {
    const item = ADJUSTMENTS[index]
    if (!item) return
    const { edit: now, aside: held } = latest.current
    const value = now.adjust[item.name] ?? 0
    const back = value !== 0 ? 0 : (held[item.name] ?? item.on ?? 0)
    if (back === value) return
    setEdit((e) => withAdjust(e, item.name, back))
    setAside(({ [item.name]: _, ...rest }) => (value !== 0 ? { ...rest, [item.name]: value } : rest))
  }, [])

  const filterIndex = Math.max(0, FILTERS.findIndex((filter) => (filter.name ?? undefined) === edit.filter))
  const pickFilter = useCallback((index: number) => setEdit((now) => ({ ...now, filter: FILTERS[index]?.name ?? undefined })), [])
  const setFilterAmount = useCallback((filterAmount: number) => setEdit((now) => ({ ...now, filterAmount })), [])
  const setStraighten = useCallback((straighten: number) => setEdit((now) => ({ ...now, straighten })), [])
  const none = useCallback(() => {}, [])

  // A filter's tile shows it over the adjustments, the photo the way up it is now.
  const under = useMemo(
    () => ({ ...NEUTRAL, adjust: edit.adjust, turns: edit.turns, flip: edit.flip }),
    [edit.adjust, edit.turns, edit.flip],
  )

  const insets = useMemo(
    () =>
      landscape
        ? [safe.top + BAR, safe.left + EDGE + RAIL + EDGE, safe.bottom + EDGE, safe.right + EDGE + RULER + STRIP + 6]
        : [safe.top + BAR, 0, safe.bottom + BELOW, 0],
    [landscape, safe.top, safe.left, safe.bottom, safe.right],
  )

  const label = mode === 'adjust' ? adjustment.title : mode === 'filters' ? (FILTERS[filterIndex]?.title ?? '') : 'Straighten'
  const shown = useMemo(() => (comparing ? withoutColor(edit) : edit), [comparing, edit])

  const renderDial = useCallback(
    (index: number, selected: boolean) => {
      const item: Adjustment | undefined = ADJUSTMENTS[index]
      if (!item) return null
      const value = edit.adjust[item.name] ?? 0
      return <Dial symbol={item.symbol} share={value / 100} text={signed(value)} selected={selected} aside={item.name in aside} />
    },
    [edit.adjust, aside],
  )
  const renderFilter = useCallback(
    (index: number, selected: boolean) => <FilterTile Canvas={Canvas} assetId={assetId} edit={under} name={FILTERS[index]?.name ?? null} selected={selected} />,
    [Canvas, assetId, under],
  )
  const renderStraighten = useCallback(
    (_: number, selected: boolean) => (
      <Dial symbol="level" share={edit.straighten / STRAIGHTEN_MAX} text={degrees(edit.straighten)} selected={selected} aside={false} />
    ),
    [edit.straighten],
  )

  // Remounted with the phone's turn: each opens where it stands, along the way it now scrolls.
  const way = landscape ? 'down' : 'across'
  // Worked out, not measured: a ruler measured after its first render came in a frame late with
  // each dial chosen.
  const length = landscape ? height - safe.top - BAR - safe.bottom - EDGE : width
  const strip =
    mode === 'adjust' ? (
      <Wheel
        key={`adjust:${way}`}
        count={ADJUSTMENTS.length}
        selected={dial}
        onSelect={setDial}
        onPressSelected={toggle}
        slot={DIAL_SLOT}
        length={length}
        vertical={landscape}
        render={renderDial}
      />
    ) : mode === 'filters' ? (
      <Wheel
        key={`filters:${way}`}
        count={FILTERS.length}
        selected={filterIndex}
        onSelect={pickFilter}
        slot={TILE_SLOT}
        length={length}
        vertical={landscape}
        render={renderFilter}
      />
    ) : (
      <Wheel
        key={`crop:${way}`}
        count={1}
        selected={0}
        onSelect={none}
        slot={DIAL_SLOT}
        length={length}
        vertical={landscape}
        render={renderStraighten}
      />
    )
  const ruler =
    mode === 'adjust' ? (
      <Ruler
        key={`${adjustment.name}:${way}`}
        value={edit.adjust[adjustment.name] ?? 0}
        min={adjustment.min}
        max={100}
        step={1}
        tick={2}
        major={5}
        onChange={setAdjustment}
        length={length}
        vertical={landscape}
      />
    ) : mode === 'filters' ? (
      edit.filter ? (
        <Ruler
          key={`filter:${way}`}
          value={edit.filterAmount}
          min={0}
          max={100}
          step={1}
          tick={2}
          major={5}
          onChange={setFilterAmount}
          length={length}
          vertical={landscape}
        />
      ) : null
    ) : (
      <Ruler
        key={`straighten:${way}`}
        value={edit.straighten}
        min={-STRAIGHTEN_MAX}
        max={STRAIGHTEN_MAX}
        step={0.5}
        tick={1}
        major={5}
        onChange={setStraighten}
        length={length}
        vertical={landscape}
      />
    )

  return (
    <View style={styles.root}>
      <Bar
        title={landscape && opened ? label : ''}
        mode={mode}
        ready={opened !== null}
        changed={changed}
        busy={busy}
        edited={opened?.edited ?? false}
        resettable={mode === 'crop' ? hasCrop(edit) : mode === 'filters' ? edit.filter !== undefined : Object.keys(edit.adjust).length > 0}
        shape={shape}
        onCancel={cancel}
        onDone={done}
        onFlip={flip}
        onRotate={rotate}
        onShape={pickShape}
        onUpright={setUpright}
        onReset={reset}
        onRevert={revert}
      />
      <Canvas
        style={StyleSheet.absoluteFill}
        assetId={assetId}
        edit={opened ? shown : undefined}
        cropToken={cropToken}
        mode={mode}
        aspect={opened ? shapeAspect(shape, opened.size, edit.turns) : 0}
        insets={insets}
        onReady={onReady}
        onCrop={onCrop}
        onFail={onFail}
      />
      {/* Held, the photo shows without its colour edits, as Photos shows the original. Not in Crop,
          where the photo is the canvas's to drag. */}
      {opened && mode !== 'crop' && hasColor(edit) && (
        <Pressable
          style={[styles.hold, { top: insets[0], left: insets[1], bottom: insets[2], right: insets[3] }]}
          delayLongPress={200}
          onLongPress={() => setComparing(true)}
          onPressOut={() => setComparing(false)}
          accessibilityLabel="Show Original"
        />
      )}
      {comparing && (
        <View style={[styles.badge, { top: safe.top + BAR + 6 }]} pointerEvents="none">
          <Text style={styles.badgeText}>ORIGINAL</Text>
        </View>
      )}
      {opened && !landscape && (
        <View style={[styles.below, { paddingBottom: safe.bottom + EDGE }]} pointerEvents={busy ? 'none' : 'box-none'}>
          <Text style={styles.label} numberOfLines={1}>
            {label.toUpperCase()}
          </Text>
          <View style={styles.stripAcross}>{strip}</View>
          <View style={styles.rulerAcross}>{ruler}</View>
          <Rail mode={mode} onMode={pickMode} vertical={false} />
        </View>
      )}
      {opened && landscape && (
        <View style={[styles.leading, { left: safe.left + EDGE, top: safe.top + BAR, bottom: safe.bottom + EDGE }]} pointerEvents={busy ? 'none' : 'box-none'}>
          <Rail mode={mode} onMode={pickMode} vertical />
        </View>
      )}
      {opened && landscape && (
        <View
          style={[styles.trailing, { right: safe.right + EDGE, top: safe.top + BAR, bottom: safe.bottom + EDGE }]}
          pointerEvents={busy ? 'none' : 'box-none'}
        >
          <View style={styles.stripDown}>{strip}</View>
          <View style={styles.rulerDown}>{ruler}</View>
        </View>
      )}
      {(!opened || busy) && (
        <View style={styles.waiting} pointerEvents="none">
          <ActivityIndicator color="#fff" />
        </View>
      )}
    </View>
  )
}

/** Whether this build can edit a photo: the canvas and the saving are native. */
export const canEdit = EditCanvasView !== null && ImageryEditor !== null

/**
 * The editor, as Photos lays it out: the photo, the modes in a capsule (Adjust, Filters, Crop),
 * and over them the mode's dials or filters and the ruler that sets the one in the middle. The
 * photo is drawn, cropped and saved by the media kit's canvas; this is everything around it.
 */
export function Editor({ id }: { id: string }) {
  if (!EditCanvasView || !ImageryEditor) return null
  return <EditorScreen id={id} Canvas={EditCanvasView} saver={ImageryEditor} />
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  fill: { flex: 1 },
  ticker: { position: 'absolute', width: 0, height: 0 },
  slot: { alignItems: 'center', justifyContent: 'center' },

  mark: { position: 'absolute', backgroundColor: 'rgba(255,255,255,0.4)' },
  markLong: { backgroundColor: 'rgba(255,255,255,0.85)' },
  zero: { position: 'absolute', width: 4, height: 4, borderRadius: 2, backgroundColor: '#fff' },
  needle: { position: 'absolute', borderRadius: 1, backgroundColor: YELLOW },

  dial: { width: DIAL, height: DIAL, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: DIAL, height: DIAL, borderRadius: DIAL / 2, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.22)' },
  mirrored: { transform: [{ scaleX: -1 }] },
  rightHalf: { position: 'absolute', left: DIAL / 2, top: 0, width: DIAL / 2, height: DIAL, overflow: 'hidden' },
  leftHalf: { position: 'absolute', left: 0, top: 0, width: DIAL / 2, height: DIAL, overflow: 'hidden' },
  sweep: { position: 'absolute', top: 0, width: DIAL / 2, height: DIAL },
  face: { width: DIAL - 5, height: DIAL - 5, borderRadius: (DIAL - 5) / 2, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  amount: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'], paddingHorizontal: 4 },

  tile: { width: TILE, height: TILE, borderRadius: 9, overflow: 'hidden', borderWidth: 2, borderColor: 'transparent' },
  tileOn: { borderColor: '#fff' },
  tilePicture: { flex: 1 },

  rail: { alignSelf: 'center' },
  railAcross: { flexDirection: 'row', height: RAIL, paddingHorizontal: 8 },
  railDown: { width: RAIL, paddingVertical: 8 },
  railGlass: { borderRadius: RAIL / 2 },
  railItemAcross: { width: 78, height: RAIL, alignItems: 'center', justifyContent: 'center', gap: 2 },
  railItemDown: { width: RAIL, height: 56, alignItems: 'center', justifyContent: 'center' },
  railText: { color: DIM, fontSize: 10, fontWeight: '500' },
  railTextOn: { color: '#fff' },
  pointerAcross: { position: 'absolute', bottom: 1, left: '50%', marginLeft: -3.5 },
  pointerDown: { position: 'absolute', left: 1, top: '50%', marginTop: -3.5 },

  below: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 6 },
  label: { height: LABEL, lineHeight: LABEL, textAlign: 'center', color: '#fff', fontSize: 12, fontWeight: '600', letterSpacing: 0.6 },
  stripAcross: { height: STRIP },
  rulerAcross: { height: RULER, marginBottom: 10 },
  leading: { position: 'absolute', justifyContent: 'center' },
  trailing: { position: 'absolute', flexDirection: 'row' },
  stripDown: { width: STRIP },
  rulerDown: { width: RULER },

  hold: { position: 'absolute' },
  badge: { position: 'absolute', alignSelf: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.6)' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '600', letterSpacing: 0.6 },
  waiting: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
})
