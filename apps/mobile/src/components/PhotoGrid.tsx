import { GlassView } from 'expo-glass-effect'
import { router, Stack } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PlatformColor, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  addToAlbum,
  copyAsset,
  deleteAssets,
  deleteForever,
  duplicateAsset,
  recoverAssets,
  setFavorite,
  setFavorites,
  shareAsset,
  trashedIds,
} from '@/lib/actions'
import { setArchived } from '@/lib/archive'
import { useAccount } from '@/core/account'
import { database } from '@/core/db'
import { useAlbums } from '@/lib/albums'
import {
  addToServerAlbum,
  albumLabel,
  type AlbumRole,
  confirmDeleteAlbum,
  confirmLeaveAlbum,
  explainRefused,
  promptNewAlbum,
  promptRenameAlbum,
  refusedTitle,
  removeFromServerAlbum,
  roleOf,
  saveToLibrary,
  serverAlbum,
  useAlbumsToAddTo,
  useServerAlbum,
} from '@/lib/server-albums'
import { startShareLink } from '@/lib/share-links'
import { backedUpIds } from '@/core/backup'
import { backUp, downloadToIPhone, removeFromIPhone } from '@/lib/back-up'
import { dateRange, duration, itemCount } from '@/lib/format'
import { defaultLevel, gapFor, levelsFor, radiusFor, useGridLevel } from '@/lib/grid-levels'
import { useAspectRatioGrid } from '@/lib/grid-options'
import { FILTERS, type Filter, isRemote, listKey, type Scope, timelineQuery, useAssets, useTimelineGeneration } from '@/lib/library'
import { registerGrid } from '@/lib/diagnostics'
import { noteOrigin, useHiddenTile } from '@/lib/viewer-transition'
import { confirmStopSeeing, dayTitle, type Partner, setShowInLibrary, usePartnerLibrary } from '@/lib/partners'
import { type GridMenuAction, type PhotoGridHandle, PhotoGridView, type VisibleDates } from '../../modules/imagery-media'
import { NavBarTitle } from '../../modules/nav-bar-title'
import { LimitedAccessNote } from './AccessGate'

/** Signed in, photos go into Imagery's albums (`server:` ids, or `new` for a new one); signed out,
 *  into the iPhone's own. */
function addTo(ids: string[], album: string | undefined) {
  if (!album) return
  if (album === 'new') return promptNewAlbum(ids)
  if (album.startsWith('server:')) return addToServerAlbum(album.slice(7), ids)
  for (const id of ids) void addToAlbum(id, album)
}

function runMenu(id: string, action: GridMenuAction, album?: string, inAlbum?: string | null) {
  switch (action) {
    case 'save':
      return saveToLibrary([id])
    case 'removeFromAlbum':
      return inAlbum ? removeFromServerAlbum(inAlbum, [id]) : undefined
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
      return addTo([id], album)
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
    case 'archive':
      return setArchived([id], true)
    case 'unarchive':
      return setArchived([id], false)
    case 'deleteForever':
      return deleteForever([id])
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
  const deviceAlbums = useAlbums()
  const ownAlbums = useAlbumsToAddTo()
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
  const inArchive = scope.kind === 'archive'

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
  // Where a photo can be added: Imagery's albums once there is a server, the iPhone's before.
  const signedIn = account !== null
  const addable = useMemo(
    () =>
      signedIn
        ? [{ id: 'new', title: 'New Album…' }, ...ownAlbums.filter((a) => a.id !== albumOf(scope)).map((a) => ({ id: `server:${a.id}`, title: albumLabel(a) }))]
        : deviceAlbums.map((a) => ({ id: a.id, title: a.title })),
    [signedIn, ownAlbums, deviceAlbums, scope],
  )
  const albumIds = useMemo(() => addable.map((a) => a.id), [addable])
  // In a shared album, someone else's photos can only be saved, and taken out by the owner.
  const inAlbum = albumOf(scope)
  const album = useServerAlbum(inAlbum)
  const role = album ? roleOf(album) : null
  const partnerLibrary = scope.kind === 'partner' ? scope.id : null
  const partner = usePartnerLibrary(partnerLibrary)
  // Someone else's photos: in an album, those others added; elsewhere, a partner's, which the
  // Library holds where the account chose to have them there.
  const theirKey = useMemo(() => {
    if (!signedIn || inTrash || inArchive) return ''
    const db = database()
    const rows = inAlbum
      ? db.getAllSync<{ id: string }>(
          `SELECT 'imagery://' || r.id || '?v=' || r.updated_at AS id FROM album_asset m JOIN remote_asset r ON r.id = m.asset_id
           WHERE m.album_id = ? AND r.shared = 1`,
          inAlbum,
        )
      : partnerLibrary
        ? db.getAllSync<{ id: string }>(
            `SELECT 'imagery://' || id || '?v=' || updated_at AS id FROM remote_asset WHERE library_id = ? AND partner = 1 AND deleted_at IS NULL`,
            partnerLibrary,
          )
        : db.getAllSync<{ id: string }>(
            `SELECT 'imagery://' || id || '?v=' || updated_at AS id FROM remote_asset WHERE partner = 1 AND album_only = 0 AND deleted_at IS NULL`,
          )
    return rows.map((r) => r.id).join('\n')
  }, [signedIn, inTrash, inArchive, inAlbum, partnerLibrary, generation])
  const theirIds = useMemo(() => (theirKey ? theirKey.split('\n') : []), [theirKey])
  const albumTitles = useMemo(() => addable.map((a) => a.title), [addable])
  const selectedIds = useMemo(() => [...selected], [selected])
  // The selection's actions are the photo library's, so they act on the photos on this iPhone.
  const onPhone = useMemo(() => selectedIds.filter((id) => !isRemote(id)), [selectedIds])
  const picked = useMemo(() => {
    const theirs = new Set(theirIds)
    const mine = selectedIds.filter((id) => !theirs.has(id))
    return { theirs: selectedIds.length - mine.length, mine, removable: role === 'owner' ? selectedIds : role === 'add' ? mine : [] }
  }, [selectedIds, theirIds, role])
  const hearted = useMemo(() => {
    if (picked.mine.length === 0) return false
    const hearts = new Set(assets.filter((a) => a.favorite).map((a) => a.id))
    return picked.mine.every((id) => hearts.has(id))
  }, [picked, assets])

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
        addable={addable}
        album={inAlbum}
        role={role}
        shared={album !== null && (album.owner !== null || album.people.length > 0)}
        picked={picked}
        hearted={hearted}
        inArchive={inArchive}
        partner={partner}
      />
      {/* Its own module's, not the header's: a new count sets the subtitle and nothing else. */}
      {NavBarTitle && (
        <NavBarTitle
          subtitle={
            visible && !visible.newest && assets.length > 0 && !inTrash
              ? dateRange(visible.first, visible.last)
              : done || assets.length > 0
                ? album?.owner
                  ? `${itemCount(assets.length)} · Shared by ${album.owner.name}`
                  : partner?.since
                    ? `${itemCount(assets.length)} · From ${dayTitle(partner.since)}`
                    : itemCount(assets.length)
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
              archived={inArchive}
              theirIds={theirIds}
              removesTheirs={role === 'owner'}
              onOpen={(e) => open(e.nativeEvent)}
              onToggle={(e) => toggle(e.nativeEvent.id)}
              onMenu={(e) => void runMenu(e.nativeEvent.id, e.nativeEvent.action, e.nativeEvent.album, inAlbum)}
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
                  {inTrash
                    ? 'Nothing deleted on your server'
                    : inArchive
                      ? 'Nothing archived'
                      : partner && filter === 'all'
                        ? `${partner.person.name} has no photos to share yet`
                        : filter === 'all'
                        ? 'No photos yet'
                        : 'Nothing matches this filter'}
                </Text>
                <LimitedAccessNote />
              </View>
            )}
            {(overPhotos || album?.refused) && (
              <View style={[styles.note, { bottom: insets.bottom + 12 }]} pointerEvents="box-none">
                {album?.refused && (
                  <GlassView style={styles.capsule}>
                    <Pressable onPress={() => explainRefused(album)} style={styles.capsuleButton} accessibilityRole="button">
                      <Text style={styles.capsuleText}>{refusedTitle(album.refused.count)}</Text>
                    </Pressable>
                  </GlassView>
                )}
                {overPhotos && <LimitedAccessNote floating />}
              </View>
            )}
          </View>
        </SafeAreaView>
      </View>
    </>
  )
}

function albumOf(scope: Scope): string | null {
  return scope.kind === 'serverAlbum' ? scope.id : null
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
  /** The albums the selection can be added to, as the grid's menus list them. */
  addable: { id: string; title: string }[]
  /** The Imagery album this grid shows, if it shows one: its bar can rename and delete it. */
  album: string | null
  /** What the account may do in that album. */
  role: AlbumRole | null
  /** It is shared: with people, or with the account by someone else. */
  shared: boolean
  /** The selection in an album: how many are someone else's, which are the account's own, and
   *  which it may take out of the album. */
  picked: { theirs: number; mine: string[]; removable: string[] }
  /** Every one of the account's own that is picked is a favorite already. */
  hearted: boolean
  /** The grid shows the archive: Select unarchives rather than archives. */
  inArchive: boolean
  /** The library someone shares with the account, where the grid shows one. */
  partner: Partner | null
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
  addable,
  album,
  role,
  shared,
  picked,
  hearted,
  inArchive,
  partner,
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
          {inTrash && (
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction icon="arrow.uturn.backward" onPress={() => void recoverAssets(trashedIds())}>
                Recover All
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon="trash" destructive onPress={() => void deleteForever(trashedIds(), 'Delete All')}>
                Delete All
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
          {partner && (
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction
                icon="photo.on.rectangle"
                isOn={partner.inPhotos}
                onPress={() => void setShowInLibrary(partner, !partner.inPhotos)}
              >
                Show in Library
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="rectangle.portrait.and.arrow.right"
                destructive
                onPress={() => confirmStopSeeing(partner, () => router.back())}
              >
                Stop Seeing
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
          {album && role !== 'owner' && (
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction icon="person.2" onPress={() => router.push({ pathname: '/album-people', params: { id: album } })}>
                People
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="rectangle.portrait.and.arrow.right"
                destructive
                onPress={() => {
                  const shown = serverAlbum(album)
                  if (shown) confirmLeaveAlbum(shown, () => router.back())
                }}
              >
                Leave Album
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
          {album && role === 'owner' && (
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction icon="person.2" onPress={() => router.push({ pathname: '/album-people', params: { id: album } })}>
                {shared ? 'People' : 'Share with People…'}
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon="link" onPress={() => startShareLink({ kind: 'album', albumId: album, title })}>
                Share Link
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="pencil"
                onPress={() => promptRenameAlbum(album, title, (name) => router.setParams({ title: name }))}
              >
                Rename Album
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon="trash" destructive onPress={() => confirmDeleteAlbum(album, title, () => router.back())}>
                Delete Album
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button onPress={onSelecting}>{selecting ? 'Done' : 'Select'}</Stack.Toolbar.Button>
      </Stack.Toolbar>
      {selecting && inTrash && (
        // Photos' Recently Deleted: Delete and Recover at the two ends.
        <Stack.Toolbar>
          <Stack.Toolbar.Button
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await deleteForever(selectedIds)) onDone()
            }}
          >
            Delete
          </Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            disabled={selectedIds.length === 0}
            onPress={async () => {
              if (await recoverAssets(selectedIds)) onDone()
            }}
          >
            Recover
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      {selecting && !inTrash && (
        <Stack.Toolbar>
          {signedIn ? (
            // Photos' Share, and a link to the photos for people with no account.
            <Stack.Toolbar.Menu icon="square.and.arrow.up" accessibilityLabel="Share" disabled={selectedIds.length === 0}>
              <Stack.Toolbar.MenuAction
                icon="square.and.arrow.up"
                disabled={selectedIds.length !== 1}
                onPress={() => selectedIds[0] && shareAsset(selectedIds[0])}
              >
                Share Photo
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="link"
                disabled={picked.theirs > 0}
                onPress={() => {
                  startShareLink({ kind: 'photos', ids: selectedIds })
                  onDone()
                }}
              >
                Share Link
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          ) : (
            <Stack.Toolbar.Button
              icon="square.and.arrow.up"
              accessibilityLabel="Share"
              disabled={onPhone.length !== 1}
              onPress={() => onPhone[0] && shareAsset(onPhone[0])}
            />
          )}
          {signedIn && <Stack.Toolbar.Spacer />}
          {/* Photos' More: Add to Album, and here Archive, which is where Photos keeps Hide. */}
          {signedIn && (
            <Stack.Toolbar.Menu icon="ellipsis.circle" accessibilityLabel="More" disabled={selectedIds.length === 0}>
              {picked.theirs > 0 && (
                <Stack.Toolbar.MenuAction
                  icon="square.and.arrow.down"
                  onPress={async () => {
                    if (await saveToLibrary(selectedIds)) onDone()
                  }}
                >
                  Save to Library
                </Stack.Toolbar.MenuAction>
              )}
              <Stack.Toolbar.Menu title="Add to Album" icon="rectangle.stack.badge.plus" disabled={picked.mine.length === 0}>
                {addable.map((a) => (
                  <Stack.Toolbar.MenuAction
                    key={a.id}
                    icon={a.id === 'new' ? 'plus' : undefined}
                    onPress={() => {
                      void addTo(picked.mine, a.id)
                      onDone()
                    }}
                  >
                    {a.title}
                  </Stack.Toolbar.MenuAction>
                ))}
              </Stack.Toolbar.Menu>
              <Stack.Toolbar.MenuAction
                icon="archivebox"
                disabled={picked.mine.length === 0}
                onPress={() => {
                  void setArchived(picked.mine, !inArchive)
                  onDone()
                }}
              >
                {inArchive ? 'Unarchive' : 'Archive'}
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          )}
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
          {/* The account's own, on this iPhone or only on the server; off again once all of them have it. */}
          <Stack.Toolbar.Button
            icon={hearted ? 'heart.slash' : 'heart'}
            accessibilityLabel={hearted ? 'Unfavorite' : 'Favorite'}
            disabled={picked.mine.length === 0}
            onPress={() => {
              void setFavorites(picked.mine, !hearted)
              onDone()
            }}
          />
          <Stack.Toolbar.Spacer />
          {album ? (
            // In an album, the trash asks whether the photos leave the album or the library, as in Photos.
            // Someone else's photos can't be deleted, and leave the album only where the account may take them out.
            <Stack.Toolbar.Menu
              icon="trash"
              accessibilityLabel="Remove or Delete"
              disabled={picked.removable.length === 0 && picked.mine.length === 0}
            >
              <Stack.Toolbar.MenuAction
                icon="minus.circle"
                disabled={picked.removable.length === 0}
                onPress={async () => {
                  if (await removeFromServerAlbum(album, picked.removable)) onDone()
                }}
              >
                Remove from Album
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="trash"
                destructive
                disabled={picked.mine.length === 0}
                onPress={async () => {
                  if (await deleteAssets(picked.mine)) onDone()
                }}
              >
                Delete
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          ) : (
            <Stack.Toolbar.Button
              icon="trash"
              accessibilityLabel="Delete"
              disabled={picked.mine.length === 0}
              onPress={async () => {
                if (await deleteAssets(picked.mine)) onDone()
              }}
            />
          )}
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
  note: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 8 },
  capsule: { borderRadius: 999, overflow: 'hidden', marginHorizontal: 16 },
  capsuleButton: { paddingHorizontal: 18, paddingVertical: 12 },
  capsuleText: { color: PlatformColor('systemOrange'), fontSize: 15, fontWeight: '600' },
  empty: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
})
