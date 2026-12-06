import type { AlbumDetail } from '@imagery/contracts'
import { ChevronLeft, CircleAlert, Download, Heart, HeartOff, ImageDown, ImageUp, ListMinus, LogOut, Pencil, Share2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddToAlbum, useAddToAlbumEntry } from './AlbumPicker.tsx'
import { deleteAlbum, removeFromAlbum, removePerson, renameAlbum, setAlbumCover, useAlbumsVersion } from './albums.ts'
import { album as fetchAlbum, ApiError, change, dismissRefused, newId } from './api.ts'
import { grouped, type MenuEntry } from './ContextMenu.tsx'
import { ConfirmDialog, PromptDialog } from './Dialog.tsx'
import { GAP, type GridItem, rowHeightFor, TileGrid, useSelection, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { saveToLibrary as save } from './library.ts'
import { accountMedia } from './media.ts'
import { linkTo, navigate } from './router.ts'
import { ShareDialog } from './ShareDialog.tsx'
import { toast } from './toast.tsx'
import { Viewer, type ViewerItem } from './Viewer.tsx'

const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)
const people = (n: number) => (n === 1 ? '1 person' : `${n} people`)
const refusedText = (n: number, reason: string) =>
  n === 1
    ? `A photo of yours wasn’t added: ${reason}. It’s still in your library.`
    : `${n.toLocaleString()} of your photos weren’t added: ${reason}. They’re still in your library.`

/**
 * One album: its photos newest first, as the timeline lays them out, and what can be done to it.
 * Someone else's album shared with this account shows whose it is, and offers only what they may
 * do: save its photos to their own library, add their own where they may, and leave it.
 */
export function AlbumPage({ id, userId }: { id: string; userId: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const version = useAlbumsVersion()
  const [detail, setDetail] = useState<AlbumDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'rename' | 'delete' | 'share' | 'leave' | null>(null)
  const selection = useSelection()

  const load = useCallback(() => {
    fetchAlbum(id)
      .then((d) => {
        setDetail(d)
        setMissing(false)
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) setMissing(true)
      })
  }, [id])

  // Another album opened in place starts empty and unselected (React's way to reset on a new prop).
  const [shown, setShown] = useState(id)
  if (shown !== id) {
    setShown(id)
    setDetail(null)
    setMissing(false)
    selection.end()
  }

  useEffect(() => {
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [load, version])

  const grid = useMemo<GridItem[]>(
    () =>
      (detail?.assets ?? []).map((a) => ({
        id: a.id,
        version: a.version ?? a.checksum.slice(0, 12),
        ratio: a.width && a.height ? a.width / a.height : 1,
        thumbhash: a.thumbhash,
        kind: a.kind,
        durationMs: a.durationMs,
        favorite: a.favorite,
      })),
    [detail],
  )
  const viewerItems = useMemo<ViewerItem[]>(
    () =>
      (detail?.assets ?? []).map((a) => ({
        id: a.id,
        version: a.version ?? a.checksum.slice(0, 12),
        kind: a.kind,
        takenLocal: a.takenLocal,
        favorite: a.favorite,
      })),
    [detail],
  )
  const rowHeight = rowHeightFor(width)
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])
  const picked = useMemo(() => [...selection.selected], [selection.selected])
  const byId = useMemo(() => new Map((detail?.assets ?? []).map((a) => [a.id, a])), [detail])
  const access = detail ? (detail.album.access ?? 'owner') : null
  const owner = access === 'owner'
  const mine = (assetId: string) => byId.get(assetId)?.shared !== true
  const pickedMine = picked.filter(mine)
  const pickedTheirs = picked.filter((assetId) => !mine(assetId))
  // An owner takes anything out; someone who may add takes out only their own.
  const removable = owner ? picked : access === 'add' ? pickedMine : []

  const setFavorite = useCallback(
    (assetId: string, value: boolean) => {
      setDetail((d) => d && { ...d, assets: d.assets.map((a) => (a.id === assetId ? { ...a, favorite: value } : a)) })
      change([{ type: 'SetFavorite', opId: newId(), assetId, value }]).catch(() => load())
    },
    [load],
  )

  const remove = async (assetIds: string[]) => {
    try {
      await removeFromAlbum(id, assetIds)
      toast(assetIds.length === 1 ? 'Removed from the album' : `Removed ${assetIds.length.toLocaleString()} from the album`)
    } catch (err) {
      toast(`Couldn't remove: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const makeCover = async (assetId: string) => {
    try {
      await setAlbumCover(id, assetId)
      toast('Album cover changed')
    } catch (err) {
      toast(`Couldn't change the cover: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const adding = useAddToAlbumEntry(id)
  const menu = (item: GridItem): MenuEntry[] => {
    const own = mine(item.id)
    return grouped(
      [
        own
          ? { label: item.favorite ? 'Unfavorite' : 'Favorite', icon: item.favorite ? HeartOff : Heart, run: () => setFavorite(item.id, !item.favorite) }
          : { label: 'Save to library', icon: ImageDown, run: () => void save([item.id]) },
        { label: 'Download', icon: Download, href: accountMedia.original(item.id) },
      ],
      [
        own && adding.entry([item.id]),
        owner && { label: 'Use as album cover', icon: ImageUp, run: () => void makeCover(item.id) },
        (owner || (access === 'add' && own)) && { label: 'Remove from album', icon: ListMinus, run: () => void remove([item.id]) },
      ],
    )
  }

  if (missing) {
    return (
      <main className="album-page">
        <div className="empty">
          <h2>This album isn't here</h2>
          <p>
            It may have been deleted. <a {...linkTo('/albums')}>See your albums</a>
          </p>
        </div>
      </main>
    )
  }

  const name = detail?.album.name ?? ''
  const sharedBy = detail?.album.owner?.name
  const members = detail?.album.sharedWith?.length ?? 0
  const current = open ? byId.get(open) : undefined
  const addedBy = open ? detail?.album.addedBy?.[open] : undefined
  return (
    <main className="album-page" ref={ref}>
      <div className="page-head">
        {selection.selecting ? (
          <>
            <button className="quiet icon" onClick={selection.end} aria-label="Cancel selection">
              <X size={20} />
            </button>
            <h1>{picked.length === 0 ? 'Select photos' : `${picked.length.toLocaleString()} selected`}</h1>
            <span className="spacer" />
            {pickedTheirs.length > 0 && (
              <button
                className="quiet icon labelled"
                onClick={async () => {
                  await save(pickedTheirs)
                  selection.end()
                }}
              >
                <ImageDown size={20} />
                <span>Save to library</span>
              </button>
            )}
            <AddToAlbum assetIds={pickedMine} exclude={id} onDone={selection.end} />
            {access !== 'view' && (
              <button
                className="quiet icon labelled"
                disabled={removable.length === 0}
                onClick={async () => {
                  await remove(removable)
                  selection.end()
                }}
              >
                <ListMinus size={20} />
                <span>Remove from album</span>
              </button>
            )}
          </>
        ) : (
          <>
            <a className="quiet icon" {...linkTo('/albums')} aria-label="Albums">
              <ChevronLeft size={22} />
            </a>
            <div className="album-title">
              <h1>{name}</h1>
              {detail && (
                <span className="hint" title={detail.album.owner?.address ?? undefined}>
                  {items(detail.assets.length)}
                  {sharedBy ? ` · Shared by ${sharedBy}` : members > 0 ? ` · Shared with ${people(members)}` : ''}
                </span>
              )}
            </div>
            <span className="spacer" />
            {detail && detail.assets.length > 0 && (
              <button className="quiet" onClick={selection.start}>
                Select
              </button>
            )}
            {owner || !detail ? (
              <>
                <button className="quiet icon labelled" onClick={() => setDialog('share')} disabled={!detail}>
                  <Share2 size={18} />
                  <span>Share</span>
                </button>
                <button className="quiet icon" onClick={() => setDialog('rename')} aria-label="Rename album" title="Rename album" disabled={!detail}>
                  <Pencil size={18} />
                </button>
                <button className="quiet icon" onClick={() => setDialog('delete')} aria-label="Delete album" title="Delete album" disabled={!detail}>
                  <Trash2 size={18} />
                </button>
              </>
            ) : (
              <button className="quiet icon labelled" onClick={() => setDialog('leave')}>
                <LogOut size={18} />
                <span>Leave</span>
              </button>
            )}
          </>
        )}
      </div>
      {detail?.album.refused && !selection.selecting && (
        <p className="share-note album-note" role="status">
          <CircleAlert size={16} />
          <span>{refusedText(detail.album.refused.count, detail.album.refused.reason)}</span>
          <button className="quiet small" onClick={() => void dismissRefused(id).then(load, () => toast('Couldn’t dismiss it'))}>
            Dismiss
          </button>
        </p>
      )}
      {detail && detail.assets.length === 0 && (
        <div className="empty">
          <h2>No photos in this album yet</h2>
          {access === 'view' ? (
            <p>{sharedBy} hasn't added any yet.</p>
          ) : (
            <p>
              Drop photos here to upload them into {name}, or in <a {...linkTo('/')}>Photos</a> choose Select, pick some, and add them.
            </p>
          )}
        </div>
      )}
      {layout && (
        <TileGrid
          items={grid}
          layout={layout}
          height={layout.height}
          selecting={selection.selecting}
          selected={selection.selected}
          onOpen={setOpen}
          onToggle={selection.toggle}
          menu={menu}
        />
      )}
      {open && (
        <Viewer
          items={viewerItems}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={current?.shared ? undefined : setFavorite}
          subtitle={addedBy && (current?.shared ? `Added by ${addedBy}` : 'Added by you')}
          actions={
            <>
              {current?.shared ? (
                <button className="quiet icon labelled on-dark" onClick={() => void save([open])}>
                  <ImageDown size={20} />
                  <span>Save to library</span>
                </button>
              ) : (
                <AddToAlbum assetIds={[open]} exclude={id} dark />
              )}
              {owner && (
                <button className="quiet icon on-dark" onClick={() => void makeCover(open)} aria-label="Use as album cover" title="Use as album cover">
                  <ImageUp size={20} />
                </button>
              )}
              {(owner || (access === 'add' && mine(open))) && (
                <button
                  className="quiet icon on-dark"
                  onClick={async () => {
                    const index = viewerItems.findIndex((v) => v.id === open)
                    const next = viewerItems[index + 1] ?? viewerItems[index - 1]
                    await remove([open])
                    setOpen(next?.id ?? null)
                  }}
                  aria-label="Remove from album"
                  title="Remove from album"
                >
                  <ListMinus size={20} />
                </button>
              )}
            </>
          }
        />
      )}
      {adding.dialog}
      {dialog === 'share' && (
        <ShareDialog title={`“${name}”`} albumId={id} sharedWith={detail?.album.sharedWith ?? []} onPeopleChanged={load} onClose={() => setDialog(null)} />
      )}
      {dialog === 'leave' && (
        <ConfirmDialog
          title={`Leave “${name}”?`}
          message={
            access === 'add'
              ? `It goes from your albums, and the photos you added leave it with you. They stay in your library.`
              : `It goes from your albums. ${sharedBy} can share it with you again.`
          }
          confirm="Leave album"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await removePerson(id, userId)
            navigate('/albums')
          }}
        />
      )}
      {dialog === 'rename' && (
        <PromptDialog title="Rename album" initial={name} confirm="Rename" onClose={() => setDialog(null)} onSubmit={(next) => renameAlbum(id, next)} />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={`Delete “${name}”?`}
          message="The album goes. Its photos stay in your library."
          confirm="Delete album"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await deleteAlbum(id)
            navigate('/albums')
          }}
        />
      )}
    </main>
  )
}
