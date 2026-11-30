import { LegendList } from '@legendapp/list/react-native'
import { Stack } from 'expo-router'
import { useCallback, useMemo, useRef, useState } from 'react'
import { PlatformColor, StyleSheet, Text, View } from 'react-native'
import { GestureDetector } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { deleteAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAlbums } from '@/lib/albums'
import { geometry, levelsFor, radiusFor, useGridLevel } from '@/lib/grid-levels'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, type GridAsset, listKey, type Scope, useAssets } from '@/lib/library'
import { NavBarTitle } from '../../modules/nav-bar-title'
import { GridCell } from './GridCell'
import { InsetsProbe, useGridZoom } from './GridZoom'
import { LimitedAccessNote } from './AccessGate'

function itemCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'Item' : 'Items'}`
}

/**
 * Photos' grid: square cells edge to edge, oldest at the top and opening at the newest, running up
 * under a title drawn white over a dark shade and the soft edge, and pinched between densities. It
 * stays inside the safe area at the sides, so where the tab bar is a column beside it, the column
 * has the edge to itself.
 */
export function PhotoGrid({ scope, title }: { scope: Scope; title: string }) {
  const [filter, setFilter] = useState<Filter>('all')
  const { assets, done } = useAssets(scope, filter)
  const albums = useAlbums()
  const [aspectRatio, setAspectRatio] = useAspectRatioGrid()
  const insets = useSafeAreaInsets()
  const [box, setBox] = useState({ width: 0, height: 0 })
  const width = box.width
  const [storedLevel, setLevel] = useGridLevel()
  const densities = useMemo(() => levelsFor(width), [width])
  const level = Math.min(storedLevel, densities.length - 1)
  const levels = useMemo(
    () => densities.map((columns) => geometry(width, columns, assets.length)),
    [densities, width, assets.length],
  )
  const { columns, gap, tile: size } = levels[level]!
  const radius = radiusFor(columns)
  // The list opens on the newest once; after a pinch it is put where the pinch left it instead.
  const opened = useRef(false)
  const key = listKey(scope, filter)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const overPhotos = assets.length > 0
  const zoom = useGridZoom({
    assets,
    levels,
    level,
    width,
    height: box.height,
    aspectRatio,
    enabled: !selecting && overPhotos,
    onLevel: setLevel,
  })

  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const endSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }

  const counts = useMemo(() => {
    const videos = assets.filter((a) => a.video).length
    return { photos: assets.length - videos, videos }
  }, [assets])

  const renderItem = useCallback(
    ({ item, index }: { item: GridAsset; index: number }) => (
      <GridCell
        asset={item}
        column={index % columns}
        columns={columns}
        gap={gap}
        radius={radius}
        scopeKey={key}
        albums={albums}
        aspectRatio={aspectRatio}
        selecting={selecting}
        selected={selected.has(item.id)}
        onToggle={toggle}
      />
    ),
    [columns, gap, radius, key, albums, aspectRatio, selecting, selected, toggle],
  )

  const chosen = [...selected]
  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerLargeTitleStyle: overPhotos ? { color: 'white' } : undefined,
          headerTitleStyle: overPhotos ? { color: 'white' } : undefined,
        }}
      />
      {NavBarTitle && (
        <NavBarTitle
          subtitle={done || assets.length > 0 ? itemCount(assets.length) : undefined}
          dark={overPhotos}
          topEdge="soft"
          style={styles.marker}
        />
      )}
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu
          icon={filter === 'all' ? 'line.3.horizontal.decrease' : 'line.3.horizontal.decrease.circle.fill'}
          accessibilityLabel="Filter and view options"
        >
          <Stack.Toolbar.Menu inline title="Filter">
            {FILTERS.map((f) => (
              <Stack.Toolbar.MenuAction key={f.value} isOn={filter === f.value} onPress={() => setFilter(f.value)}>
                {f.title}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction
              icon="aspectratio"
              isOn={aspectRatio}
              onPress={() => setAspectRatio(!aspectRatio)}
            >
              Aspect Ratio Grid
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button onPress={() => (selecting ? endSelecting() : setSelecting(true))}>
          {selecting ? 'Done' : 'Select'}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      {selecting && (
        <Stack.Toolbar>
          <Stack.Toolbar.Button
            icon="square.and.arrow.up"
            accessibilityLabel="Share"
            disabled={chosen.length !== 1}
            onPress={() => chosen[0] && shareAsset(chosen[0])}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="heart"
            accessibilityLabel="Favorite"
            disabled={chosen.length === 0}
            onPress={() => {
              for (const id of chosen) void setFavorite(id, true)
              endSelecting()
            }}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="trash"
            accessibilityLabel="Delete"
            disabled={chosen.length === 0}
            onPress={async () => {
              if (await deleteAssets(chosen)) endSelecting()
            }}
          />
        </Stack.Toolbar>
      )}
      <SafeAreaView edges={['left', 'right']} style={styles.root}>
        <GestureDetector gesture={zoom.gesture}>
          <View style={styles.root} onLayout={(e) => setBox(e.nativeEvent.layout)}>
            {width > 0 && (
              <Animated.View style={[StyleSheet.absoluteFill, styles.live, zoom.liveStyle]}>
                <LegendList
                  ref={zoom.list as never}
                  key={columns}
                  data={assets}
                  numColumns={columns}
                  keyExtractor={(a) => a.id}
                  renderItem={renderItem}
                  extraData={`${size}:${aspectRatio}:${selecting}:${selected.size}:${albums.length}`}
                  getFixedItemSize={() => size + gap}
                  estimatedItemSize={size + gap}
                  recycleItems
                  initialScrollAtEnd={!opened.current}
                  drawDistance={size * 6}
                  contentInsetAdjustmentBehavior="automatic"
                  scrollEnabled={!zoom.zooming}
                  scrollEventThrottle={16}
                  onScroll={(e) => zoom.onListScroll(e.nativeEvent.contentOffset.y)}
                  onLoad={() => {
                    opened.current = true
                    zoom.onListLoad()
                  }}
                  style={styles.root}
                  ListFooterComponent={
                    <View style={styles.footer} onLayout={(e) => zoom.onFooterHeight(e.nativeEvent.layout.height)}>
                      <LimitedAccessNote />
                      {done && (
                        <Text style={styles.count}>
                          {[
                            counts.photos && `${counts.photos.toLocaleString()} ${counts.photos === 1 ? 'Photo' : 'Photos'}`,
                            counts.videos && `${counts.videos.toLocaleString()} ${counts.videos === 1 ? 'Video' : 'Videos'}`,
                          ]
                            .filter(Boolean)
                            .join(', ') || (filter === 'all' ? 'No photos yet' : 'Nothing matches this filter')}
                        </Text>
                      )}
                    </View>
                  }
                />
              </Animated.View>
            )}
            {zoom.layers}
            <InsetsProbe onInsets={zoom.onInsets} />
            {overPhotos && <View pointerEvents="none" style={[styles.shade, { height: insets.top + 110 }]} />}
          </View>
        </GestureDetector>
      </SafeAreaView>
    </>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  marker: { position: 'absolute', width: 0, height: 0 },
  live: { transformOrigin: 'left top' },
  shade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.25) 55%, rgba(0, 0, 0, 0))',
  },
  footer: { paddingTop: 12, paddingBottom: 24, alignItems: 'center' },
  count: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
})
