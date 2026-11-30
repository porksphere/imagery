import { router, Stack } from 'expo-router'
import { useCallback, useMemo, useRef, useState } from 'react'
import { PlatformColor, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { addToAlbum, copyAsset, deleteAssets, duplicateAsset, setFavorite, shareAsset } from '@/lib/actions'
import { useAlbums } from '@/lib/albums'
import { duration, itemCount } from '@/lib/format'
import { gapFor, levelsFor, radiusFor, useGridLevel } from '@/lib/grid-levels'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, listKey, type Scope, useAssets } from '@/lib/library'
import { noteOrigin, useHiddenTile } from '@/lib/viewer-transition'
import { type GridMenuAction, type PhotoGridHandle, PhotoGridView } from '../../modules/imagery-media'
import { NavBarTitle } from '../../modules/nav-bar-title'
import { LimitedAccessNote } from './AccessGate'

function runMenu(id: string, action: GridMenuAction, album?: string) {
  switch (action) {
    case 'copy':
      return copyAsset(id)
    case 'duplicate':
      return duplicateAsset(id)
    case 'share':
      return shareAsset(id)
    case 'favorite':
      return setFavorite(id, true)
    case 'unfavorite':
      return setFavorite(id, false)
    case 'album':
      return album ? addToAlbum(id, album) : undefined
    case 'delete':
      return deleteAssets([id])
  }
}

/**
 * Photos' grid: the media kit's native grid of square tiles, opening at the newest, running up
 * under a title drawn white over a dark shade and the soft edge, and pinched between densities.
 * It stays inside the safe area at the sides, so where the tab bar is a column beside it, the
 * column has the edge to itself.
 */
export function PhotoGrid({ scope, title }: { scope: Scope; title: string }) {
  const [filter, setFilter] = useState<Filter>('all')
  const { assets, done } = useAssets(scope, filter)
  const albums = useAlbums()
  const [aspectRatio, setAspectRatio] = useAspectRatioGrid()
  const insets = useSafeAreaInsets()
  const [width, setWidth] = useState(0)
  const [storedLevel, setLevel] = useGridLevel()
  const densities = useMemo(() => [...levelsFor(width)], [width])
  const level = Math.min(storedLevel, densities.length - 1)
  const key = listKey(scope, filter)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const hidden = useHiddenTile()
  const grid = useRef<PhotoGridHandle>(null)
  const overPhotos = assets.length > 0

  const items = useMemo(
    () => ({
      ids: assets.map((a) => a.id),
      favorites: assets.map((a) => a.favorite),
      durations: assets.map((a) => (a.video ? duration(a.duration) : '')),
    }),
    [assets],
  )
  const shape = useMemo(() => ({ gaps: densities.map(gapFor), radii: densities.map(radiusFor) }), [densities])
  const albumIds = useMemo(() => albums.map((a) => a.id), [albums])
  const albumTitles = useMemo(() => albums.map((a) => a.title), [albums])
  const selectedIds = useMemo(() => [...selected], [selected])

  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const open = useCallback(
    ({ id, x, y, width: w, height: h }: { id: string; x?: number; y?: number; width?: number; height?: number }) => {
      const rect = x !== undefined && y !== undefined && w && h ? { x, y, width: w, height: h } : null
      noteOrigin(id, rect, (photo) => grid.current?.tileRect(photo) ?? Promise.resolve(null))
      router.push({ pathname: '/photo/[id]', params: { id, scope: key } })
    },
    [key],
  )

  const endSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }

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
            <Stack.Toolbar.MenuAction icon="aspectratio" isOn={aspectRatio} onPress={() => setAspectRatio(!aspectRatio)}>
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
            disabled={selectedIds.length !== 1}
            onPress={() => selectedIds[0] && shareAsset(selectedIds[0])}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="heart"
            accessibilityLabel="Favorite"
            disabled={selectedIds.length === 0}
            onPress={() => {
              for (const id of selectedIds) void setFavorite(id, true)
              endSelecting()
            }}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="trash"
            accessibilityLabel="Delete"
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await deleteAssets(selectedIds)) endSelecting()
            }}
          />
        </Stack.Toolbar>
      )}
      <SafeAreaView edges={['left', 'right']} style={styles.root}>
        <View style={styles.root} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          {PhotoGridView ? (
            width > 0 && (
              <PhotoGridView
                ref={grid}
                style={StyleSheet.absoluteFill}
                ids={items.ids}
                favorites={items.favorites}
                durations={items.durations}
                columns={densities}
                gaps={shape.gaps}
                radii={shape.radii}
                level={level}
                aspectFit={aspectRatio}
                selecting={selecting}
                selectedIds={selectedIds}
                hiddenId={hidden}
                albumIds={albumIds}
                albumTitles={albumTitles}
                listKey={key}
                onOpen={(e) => open(e.nativeEvent)}
                onToggle={(e) => toggle(e.nativeEvent.id)}
                onMenu={(e) => void runMenu(e.nativeEvent.id, e.nativeEvent.action, e.nativeEvent.album)}
                onLevel={(e) => setLevel(e.nativeEvent.level)}
              />
            )
          ) : (
            <View style={styles.center}>
              <Text style={styles.empty}>This build of Imagery has no grid.</Text>
            </View>
          )}
          {done && assets.length === 0 && (
            <View style={styles.center} pointerEvents="box-none">
              <Text style={styles.empty}>{filter === 'all' ? 'No photos yet' : 'Nothing matches this filter'}</Text>
              <LimitedAccessNote />
            </View>
          )}
          {overPhotos && <View pointerEvents="none" style={[styles.shade, { height: insets.top + 110 }]} />}
          {overPhotos && (
            <View style={[styles.note, { bottom: insets.bottom + 12 }]} pointerEvents="box-none">
              <LimitedAccessNote floating />
            </View>
          )}
        </View>
      </SafeAreaView>
    </>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  marker: { position: 'absolute', width: 0, height: 0 },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 4 },
  shade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.25) 55%, rgba(0, 0, 0, 0))',
  },
  note: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  empty: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
})
