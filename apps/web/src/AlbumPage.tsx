import type { AlbumDetail } from '@imagery/contracts'
import { ChevronLeft, ImageUp, ListMinus, Pencil, Share2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddToAlbum } from './AlbumPicker.tsx'
import { deleteAlbum, removeFromAlbum, renameAlbum, setAlbumCover, useAlbumsVersion } from './albums.ts'
import { album as fetchAlbum, ApiError, change, newId } from './api.ts'
import { ConfirmDialog, PromptDialog } from './Dialog.tsx'
import { GAP, type GridItem, rowHeightFor, TileGrid, useSelection, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { linkTo, navigate } from './router.ts'
import { ShareDialog } from './ShareDialog.tsx'
import { toast } from './toast.tsx'
import { Viewer, type ViewerItem } from './Viewer.tsx'

const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/** One album: its photos newest first, as the timeline lays them out, and what can be done to it. */
export function AlbumPage({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const version = useAlbumsVersion()
  const [detail, setDetail] = useState<AlbumDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'rename' | 'delete' | 'share' | null>(null)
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
        version: a.checksum.slice(0, 12),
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
        version: a.checksum.slice(0, 12),
        kind: a.kind,
        takenLocal: a.takenLocal,
        favorite: a.favorite,
      })),
    [detail],
  )
  const rowHeight = rowHeightFor(width)
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])
  const picked = useMemo(() => [...selection.selected], [selection.selected])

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
            <AddToAlbum assetIds={picked} exclude={id} onDone={selection.end} />
            <button
              className="quiet icon labelled"
              disabled={picked.length === 0}
              onClick={async () => {
                await remove(picked)
                selection.end()
              }}
            >
              <ListMinus size={20} />
              <span>Remove from album</span>
            </button>
          </>
        ) : (
          <>
            <a className="quiet icon" {...linkTo('/albums')} aria-label="Albums">
              <ChevronLeft size={22} />
            </a>
            <div className="album-title">
              <h1>{name}</h1>
              {detail && <span className="hint">{items(detail.assets.length)}</span>}
            </div>
            <span className="spacer" />
            {detail && detail.assets.length > 0 && (
              <button className="quiet" onClick={selection.start}>
                Select
              </button>
            )}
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
        )}
      </div>
      {detail && detail.assets.length === 0 && (
        <div className="empty">
          <h2>No photos in this album yet</h2>
          <p>
            Drop photos here to upload them into {name}, or in <a {...linkTo('/')}>Photos</a> choose Select, pick some, and add them.
          </p>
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
        />
      )}
      {open && (
        <Viewer
          items={viewerItems}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={setFavorite}
          actions={
            <>
              <AddToAlbum assetIds={[open]} exclude={id} dark />
              <button className="quiet icon on-dark" onClick={() => void makeCover(open)} aria-label="Use as album cover" title="Use as album cover">
                <ImageUp size={20} />
              </button>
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
            </>
          }
        />
      )}
      {dialog === 'share' && <ShareDialog title={`“${name}”`} albumId={id} onClose={() => setDialog(null)} />}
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
