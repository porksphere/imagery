import { router, Stack } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PlatformColor, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { addToAlbum, copyAsset, deleteAssets, duplicateAsset, recoverAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAccount } from '@/core/account'
import { database } from '@/core/db'
import { useAlbums } from '@/lib/albums'
import { duration, itemCount } from '@/lib/format'
import { defaultLevel, gapFor, levelsFor, radiusFor, useGridLevel } from '@/lib/grid-levels'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, isRemote, listKey, type Scope, timelineQuery, useAssets, useTimelineGeneration } from '@/lib/library'
import { registerGrid } from '@/lib/diagnostics'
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
    case 'recover':
      return recoverAssets([id])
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
  const level = Math.min(storedLevel ?? defaultLevel(densities), densities.length - 1)
  const key = listKey(scope, filter)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const hidden = useHiddenTile()
  const account = useAccount()
  const grid = useRef<PhotoGridHandle>(null)
  useEffect(
    () =>
      registerGrid(title || key, {
        tileRect: (id) => grid.current?.tileRect(id) ?? Promise.resolve(null),
        diagnostics: () => grid.current?.diagnostics() ?? Promise.resolve({ mounted: false }),
      }),
    [title, key],
  )
  const overPhotos = assets.length > 0
  const inTrash = scope.kind === 'trash'
  // A new options object updates the native header, which puts the bar's large title mode back;
  // the grid renders again on every pinch, so the options change only with what they say.
  const screenOptions = useMemo(
    () => ({
      title,
      headerLargeTitleStyle: overPhotos ? { color: 'white' } : undefined,
      headerTitleStyle: overPhotos ? { color: 'white' } : undefined,
    }),
    [title, overPhotos],
  )

  // The timeline's scopes are read by the grid itself, from the database; an album's photos are
  // the photo library's and are handed to it.
  const query = useMemo(() => timelineQuery(scope, filter), [scope, filter, account])
  const generation = useTimelineGeneration()
  const items = useMemo(
    () =>
      query
        ? null
        : {
            ids: assets.map((a) => a.id),
            favorites: assets.map((a) => a.favorite),
            durations: assets.map((a) => (a.video ? duration(a.duration) : '')),
          },
    [assets, query],
  )
  const shape = useMemo(() => ({ gaps: densities.map(gapFor), radii: densities.map(radiusFor) }), [densities])
  const albumIds = useMemo(() => albums.map((a) => a.id), [albums])
  const albumTitles = useMemo(() => albums.map((a) => a.title), [albums])
  const selectedIds = useMemo(() => [...selected], [selected])
  // The selection's actions are the photo library's, so they act on the photos on this iPhone.
  const onPhone = useMemo(() => selectedIds.filter((id) => !isRemote(id)), [selectedIds])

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
      <Stack.Screen options={screenOptions} />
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
      {selecting && inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await recoverAssets(selectedIds)) endSelecting()
            }}
          >
            Recover
          </Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
        </Stack.Toolbar>
      )}
      {selecting && !inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Button
            icon="square.and.arrow.up"
            accessibilityLabel="Share"
            disabled={onPhone.length !== 1}
            onPress={() => onPhone[0] && shareAsset(onPhone[0])}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="heart"
            accessibilityLabel="Favorite"
            disabled={onPhone.length === 0}
            onPress={() => {
              for (const id of onPhone) void setFavorite(id, true)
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
                ids={items?.ids}
                favorites={items?.favorites}
                durations={items?.durations}
                databasePath={query ? database().databasePath : null}
                query={query}
                generation={generation}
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
                serverUrl={account?.url ?? null}
                serverToken={account?.token ?? null}
                trash={inTrash}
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
              <Text style={styles.empty}>
                {inTrash ? 'Nothing deleted on your server' : filter === 'all' ? 'No photos yet' : 'Nothing matches this filter'}
              </Text>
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
