import { Stack } from 'expo-router'
import { useCallback, useMemo, useRef, useState } from 'react'
import { FlatList, PixelRatio, PlatformColor, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { deleteAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAlbums } from '@/lib/albums'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, type GridAsset, listKey, type Scope, useAssets } from '@/lib/library'
import { NavBarTitle } from '../../modules/nav-bar-title'
import { GridCell } from './GridCell'
import { LimitedAccessNote } from './AccessGate'

/** Five device pixels, between columns and between rows alike, as Photos spaces its grid. */
const GAP = PixelRatio.roundToNearestPixel(5 / PixelRatio.get())

function columnsFor(width: number): number {
  if (width >= 1000) return 7
  if (width >= 700) return 5
  return 3
}

function itemCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'Item' : 'Items'}`
}

/**
 * Photos' grid: square cells edge to edge, oldest at the top and opening at the newest, running up
 * under a title drawn white over a dark shade and the soft edge. It stays inside the safe area at the sides, so where
 * the tab bar is a column beside it, the column has the edge to itself.
 */
export function PhotoGrid({ scope, title }: { scope: Scope; title: string }) {
  const [filter, setFilter] = useState<Filter>('all')
  const { assets, done } = useAssets(scope, filter)
  const albums = useAlbums()
  const [aspectRatio, setAspectRatio] = useAspectRatioGrid()
  const insets = useSafeAreaInsets()
  const [box, setBox] = useState({ width: 0, height: 0 })
  const width = box.width
  const columns = columnsFor(width)
  const size = (width - GAP * (columns - 1)) / columns
  const rowHeight = size + GAP
  const rows = Math.ceil(assets.length / columns)
  const visibleRows = Math.ceil(box.height / rowHeight) + 1
  const list = useRef<FlatList<GridAsset>>(null)
  const landedAt = useRef(0)
  const key = listKey(scope, filter)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const overPhotos = assets.length > 0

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
        slotWidth={width / columns}
        column={index % columns}
        columns={columns}
        gap={GAP}
        scopeKey={key}
        albums={albums}
        aspectRatio={aspectRatio}
        selecting={selecting}
        selected={selected.has(item.id)}
        onToggle={toggle}
      />
    ),
    [width, columns, key, albums, aspectRatio, selecting, selected, toggle],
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
        <View style={styles.root} onLayout={(e) => setBox(e.nativeEvent.layout)}>
          {/* Every row is the same height, so the list knows where each one is without measuring and
              opens on the newest straight away. Drawn once the scope has loaded, since it opens at
              the end and pages of newer photos arrive at the end. */}
          {width > 0 && done && (
            <FlatList
              ref={list}
              key={columns}
              data={assets}
              numColumns={columns}
              keyExtractor={(a) => a.id}
              renderItem={renderItem}
              extraData={`${size}:${aspectRatio}:${selecting}:${selected.size}:${albums.length}`}
              getItemLayout={(_, row) => ({ length: rowHeight, offset: rowHeight * row, index: row })}
              initialScrollIndex={Math.max(0, rows - visibleRows)}
              initialNumToRender={visibleRows}
              maxToRenderPerBatch={visibleRows}
              windowSize={9}
              removeClippedSubviews
              contentInsetAdjustmentBehavior="automatic"
              onContentSizeChange={() => {
                if (landedAt.current === columns) return
                landedAt.current = columns
                list.current?.scrollToEnd({ animated: false })
              }}
              style={styles.root}
              ListFooterComponent={
                <View style={styles.footer}>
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
          )}
          {overPhotos && <View pointerEvents="none" style={[styles.shade, { height: insets.top + 110 }]} />}
        </View>
      </SafeAreaView>
    </>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  marker: { position: 'absolute', width: 0, height: 0 },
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
