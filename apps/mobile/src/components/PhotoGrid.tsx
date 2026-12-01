import { router, Stack } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PlatformColor, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { addToAlbum, copyAsset, deleteAssets, duplicateAsset, recoverAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAccount } from '@/core/account'
import { database } from '@/core/db'
import { useAlbums } from '@/lib/albums'
import { backedUpIds } from '@/core/backup'
import { backUp, downloadToIPhone, removeFromIPhone } from '@/lib/back-up'
import { dateRange, duration, itemCount } from '@/lib/format'
import { defaultLevel, gapFor, levelsFor, radiusFor, useGridLevel } from '@/lib/grid-levels'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, isRemote, listKey, type Scope, timelineQuery, useAssets, useTimelineGeneration } from '@/lib/library'
import { registerGrid } from '@/lib/diagnostics'
import { noteOrigin, useHiddenTile } from '@/lib/viewer-transition'
import { type GridMenuAction, type PhotoGridHandle, PhotoGridView, type VisibleDates } from '../../modules/imagery-media'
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
    case 'backup':
      return backUp([id])
    case 'removeLocal':
      return removeFromIPhone([id])
    case 'download':
      return downloadToIPhone([id])
  }
}

/**
 * Photos' grid: the media kit's native grid of square tiles, opening at the newest, running up
 * under a title drawn white over a dark shade and the soft edge, and pinched between densities.
 * Its photos stay inside the safe area at the sides, so where the tab bar is a column beside it,
 * the column has the edge to itself, but for the scroll indicator, which stands at the screen's
 * edge as Photos' does.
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
  // Away from the newest photos the subtitle says when the photos in view were taken, as Photos'
  // does; at the newest, how many there are.
  const [visible, setVisible] = useState<VisibleDates | null>(null)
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

  // The timeline's scopes are read by the grid itself, from the database; an album's photos are
  // the photo library's and are handed to it.
  const query = useMemo(() => timelineQuery(scope, filter), [scope, filter, account])
  const generation = useTimelineGeneration()
  // An album is the photo library's: which of its photos are on the server is the database's.
  const backedIds = useMemo(() => (query ? null : backedUpIds()), [query, generation])
  const items = useMemo(
    () =>
      query
        ? null
        : {
            ids: assets.map((a) => a.id),
            favorites: assets.map((a) => a.favorite),
            durations: assets.map((a) => (a.video ? duration(a.duration) : '')),
            dates: assets.map((a) => a.created ?? 0),
            backed: assets.map((a) => backedIds?.has(a.id) ?? false),
          },
    [assets, query, backedIds],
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

  const endSelecting = useCallback(() => {
    setSelecting(false)
    setSelected(new Set())
  }, [])
  const toggleSelecting = useCallback(() => {
    if (selecting) endSelecting()
    else setSelecting(true)
  }, [selecting, endSelecting])

  return (
    <>
      <GridHeader
        title={title}
        overPhotos={overPhotos}
        filter={filter}
        onFilter={setFilter}
        aspectRatio={aspectRatio}
        onAspectRatio={setAspectRatio}
        selecting={selecting}
        onSelecting={toggleSelecting}
        inTrash={inTrash}
        selectedIds={selectedIds}
        onPhone={onPhone}
        signedIn={account !== null}
        onDone={endSelecting}
      />
      {/* Its own module's, not the header's: a new count sets the subtitle and nothing else. */}
      {NavBarTitle && (
        <NavBarTitle
          subtitle={
            visible && !visible.newest && assets.length > 0
              ? dateRange(visible.first, visible.last)
              : done || assets.length > 0
                ? itemCount(assets.length)
                : undefined
          }
          dark={overPhotos}
          topEdge="soft"
          keepBar
          style={styles.marker}
        />
      )}
      {/* The native grid spans the page, under any column at its sides, and keeps its photos beside
          the column itself, so its scroll indicator can stand at the screen's edge. */}
      <View style={styles.root}>
        {PhotoGridView ? (
          width > 0 && (
            <PhotoGridView
              ref={grid}
              style={StyleSheet.absoluteFill}
              ids={items?.ids}
              favorites={items?.favorites}
              durations={items?.durations}
              dates={items?.dates}
              backed={items?.backed}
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
              onVisibleDates={(e) => setVisible(e.nativeEvent)}
            />
          )
        ) : (
          <View style={styles.center}>
            <Text style={styles.empty}>This build of Imagery has no grid.</Text>
          </View>
        )}
        {overPhotos && <View pointerEvents="none" style={[styles.shade, { height: insets.top + 110 }]} />}
        <SafeAreaView edges={['left', 'right']} style={StyleSheet.absoluteFill} pointerEvents="box-none">
          <View style={styles.fill} pointerEvents="box-none" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            {done && assets.length === 0 && (
              <View style={styles.center} pointerEvents="box-none">
                <Text style={styles.empty}>
                  {inTrash ? 'Nothing deleted on your server' : filter === 'all' ? 'No photos yet' : 'Nothing matches this filter'}
                </Text>
                <LimitedAccessNote />
              </View>
            )}
            {overPhotos && (
              <View style={[styles.note, { bottom: insets.bottom + 12 }]} pointerEvents="box-none">
                <LimitedAccessNote floating />
              </View>
            )}
          </View>
        </SafeAreaView>
      </View>
    </>
  )
}

interface GridHeaderProps {
  title: string
  overPhotos: boolean
  filter: Filter
  onFilter: (filter: Filter) => void
  aspectRatio: boolean
  onAspectRatio: (on: boolean) => void
  selecting: boolean
  onSelecting: () => void
  inTrash: boolean
  selectedIds: string[]
  onPhone: string[]
  signedIn: boolean
  onDone: () => void
}

/**
 * The grid's title and bar items. Every render of these updates the native header, and
 * react-native-screens rebuilds the bar's settings on each update, so they render only when what
 * they show changes: never for a pinch, a scroll or the library changing under the grid.
 */
const GridHeader = memo(function GridHeader({
  title,
  overPhotos,
  filter,
  onFilter,
  aspectRatio,
  onAspectRatio,
  selecting,
  onSelecting,
  inTrash,
  selectedIds,
  onPhone,
  signedIn,
  onDone,
}: GridHeaderProps) {
  const screenOptions = useMemo(
    () => ({
      title,
      headerLargeTitleStyle: overPhotos ? { color: 'white' } : undefined,
      headerTitleStyle: overPhotos ? { color: 'white' } : undefined,
    }),
    [title, overPhotos],
  )
  return (
    <>
      <Stack.Screen options={screenOptions} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu
          icon={filter === 'all' ? 'line.3.horizontal.decrease' : 'line.3.horizontal.decrease.circle.fill'}
          accessibilityLabel="Filter and view options"
        >
          <Stack.Toolbar.Menu inline title="Filter">
            {FILTERS.map((f) => (
              <Stack.Toolbar.MenuAction key={f.value} isOn={filter === f.value} onPress={() => onFilter(f.value)}>
                {f.title}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction icon="aspectratio" isOn={aspectRatio} onPress={() => onAspectRatio(!aspectRatio)}>
              Aspect Ratio Grid
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button onPress={onSelecting}>{selecting ? 'Done' : 'Select'}</Stack.Toolbar.Button>
      </Stack.Toolbar>
      {selecting && inTrash && (
        <Stack.Toolbar>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await recoverAssets(selectedIds)) onDone()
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
          {signedIn && <Stack.Toolbar.Spacer />}
          {/* What's on this iPhone and what's on the server, as Google Photos lets you choose. */}
          {signedIn && (
            <Stack.Toolbar.Menu icon="icloud" accessibilityLabel="iPhone and Server">
              <Stack.Toolbar.MenuAction
                icon="icloud.and.arrow.up"
                disabled={onPhone.length === 0}
                onPress={() => {
                  backUp(onPhone)
                  onDone()
                }}
              >
                Back Up
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="iphone.slash"
                disabled={onPhone.length === 0}
                onPress={async () => {
                  if (await removeFromIPhone(onPhone)) onDone()
                }}
              >
                Remove from iPhone
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="square.and.arrow.down"
                disabled={onPhone.length === selectedIds.length}
                onPress={async () => {
                  if (await downloadToIPhone(selectedIds)) onDone()
                }}
              >
                Download to iPhone
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="heart"
            accessibilityLabel="Favorite"
            disabled={onPhone.length === 0}
            onPress={() => {
              for (const id of onPhone) void setFavorite(id, true)
              onDone()
            }}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="trash"
            accessibilityLabel="Delete"
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await deleteAssets(selectedIds)) onDone()
            }}
          />
        </Stack.Toolbar>
      )}
    </>
  )
})

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  fill: { flex: 1 },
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
