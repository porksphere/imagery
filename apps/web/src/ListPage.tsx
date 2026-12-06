import type { AssetV1 } from '@imagery/contracts'
import { ArchiveRestore, Download, Heart, HeartOff, RotateCcw, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { archived as fetchArchived, change, newId, trashed as fetchTrashed } from './api.ts'
import { grouped, type MenuEntry } from './ContextMenu.tsx'
import { ConfirmDialog } from './Dialog.tsx'
import { GAP, type GridItem, rowHeightFor, TileGrid, useSelection, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { deleteForever, setArchived, setTrashed, useLibraryVersion } from './library.ts'
import { accountMedia } from './media.ts'
import { Viewer, type ViewerItem } from './Viewer.tsx'

const DAY = 24 * 60 * 60_000
const TRASH_DAYS = 30

function daysLeft(deletedAt: number | null): string {
  const left = Math.max(0, Math.ceil((deletedAt ?? Date.now()) / DAY + TRASH_DAYS - Date.now() / DAY))
  return left === 1 ? '1 day' : `${left} days`
}

/**
 * The photos the timeline leaves out, each in a page of its own as Google Photos' web has them:
 * the Archive, newest first, and the Trash, the most recently deleted first, with each photo's
 * days left and a way to empty it.
 */
export function ListPage({ which }: { which: 'archive' | 'trash' }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const version = useLibraryVersion()
  const [assets, setAssets] = useState<AssetV1[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [emptying, setEmptying] = useState(false)
  const [forever, setForever] = useState<string[] | null>(null)
  const selection = useSelection()
  const trash = which === 'trash'

  const [shown, setShown] = useState(which)
  if (shown !== which) {
    setShown(which)
    setAssets(null)
    setOpen(null)
    selection.end()
  }

  const load = useCallback(() => {
    void (trash ? fetchTrashed() : fetchArchived()).then(({ assets: list }) => setAssets(list))
  }, [trash])

  useEffect(() => {
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [load, version])

  const grid = useMemo<GridItem[]>(
    () =>
      (assets ?? []).map((a) => ({
        id: a.id,
        version: a.version ?? a.checksum.slice(0, 12),
        ratio: a.width && a.height ? a.width / a.height : 1,
        thumbhash: a.thumbhash,
        kind: a.kind,
        durationMs: a.durationMs,
        favorite: a.favorite,
        note: trash ? daysLeft(a.deletedAt) : undefined,
      })),
    [assets, trash],
  )
  const viewerItems = useMemo<ViewerItem[]>(
    () => (assets ?? []).map((a) => ({ id: a.id, version: a.version ?? a.checksum.slice(0, 12), kind: a.kind, takenLocal: a.takenLocal, favorite: a.favorite })),
    [assets],
  )
  const rowHeight = rowHeightFor(width)
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])
  const picked = useMemo(() => [...selection.selected], [selection.selected])

  // A photo that leaves this page from the viewer hands it to the next one, or closes it.
  const leave = (id: string) => {
    const index = viewerItems.findIndex((v) => v.id === id)
    setOpen((viewerItems[index + 1] ?? viewerItems[index - 1])?.id ?? null)
  }
  const restore = async (ids: string[]) => {
    if (await (trash ? setTrashed(ids, false) : setArchived(ids, false))) selection.end()
  }

  const setFavorite = useCallback(
    (assetId: string, value: boolean) => {
      setAssets((list) => list && list.map((a) => (a.id === assetId ? { ...a, favorite: value } : a)))
      change([{ type: 'SetFavorite', opId: newId(), assetId, value }]).catch(() => load())
    },
    [load],
  )

  const menu = (item: GridItem): MenuEntry[] =>
    trash
      ? grouped(
          [{ label: 'Restore', icon: RotateCcw, run: () => void setTrashed([item.id], false) }],
          [{ label: 'Delete for good', icon: Trash2, run: () => setForever([item.id]) }],
        )
      : grouped(
          [
            { label: item.favorite ? 'Unfavorite' : 'Favorite', icon: item.favorite ? HeartOff : Heart, run: () => setFavorite(item.id, !item.favorite) },
            { label: 'Download', icon: Download, href: accountMedia.original(item.id) },
          ],
          [{ label: 'Unarchive', icon: ArchiveRestore, run: () => void setArchived([item.id], false) }],
          [{ label: 'Delete', icon: Trash2, run: () => void setTrashed([item.id], true) }],
        )

  const count = assets?.length ?? 0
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
            <button className="quiet icon labelled" disabled={picked.length === 0} onClick={() => void restore(picked)}>
              {trash ? <RotateCcw size={20} /> : <ArchiveRestore size={20} />}
              <span>{trash ? 'Restore' : 'Unarchive'}</span>
            </button>
            {trash && (
              <button className="quiet icon labelled" disabled={picked.length === 0} onClick={() => setForever(picked)}>
                <Trash2 size={20} />
                <span>Delete for good</span>
              </button>
            )}
          </>
        ) : (
          <>
            <h1>{trash ? 'Trash' : 'Archive'}</h1>
            <span className="spacer" />
            {count > 0 && (
              <button className="quiet" onClick={selection.start}>
                Select
              </button>
            )}
            {trash && count > 0 && (
              <>
                <button className="quiet" onClick={() => void restore((assets ?? []).map((a) => a.id))}>
                  Restore all
                </button>
                <button className="quiet" onClick={() => setEmptying(true)}>
                  Empty trash
                </button>
              </>
            )}
          </>
        )}
      </div>
      {trash && count > 0 && <p className="hint page-note">Photos in the trash are deleted for good after {TRASH_DAYS} days.</p>}
      {assets?.length === 0 && (
        <div className="empty">
          <h2>{trash ? 'Nothing in the trash' : 'Nothing archived'}</h2>
          <p>
            {trash
              ? `Photos you delete stay here for ${TRASH_DAYS} days before they are gone for good.`
              : 'Archive photos you want to keep but not see in Photos. They stay in their albums.'}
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
          menu={menu}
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
              <button
                className="quiet icon labelled on-dark"
                onClick={async () => {
                  const id = open
                  if (await (trash ? setTrashed([id], false) : setArchived([id], false))) leave(id)
                }}
              >
                {trash ? <RotateCcw size={20} /> : <ArchiveRestore size={20} />}
                <span>{trash ? 'Restore' : 'Unarchive'}</span>
              </button>
              <button
                className="quiet icon on-dark"
                onClick={async () => {
                  const id = open
                  if (trash) setForever([id])
                  else if (await setTrashed([id], true)) leave(id)
                }}
                aria-label={trash ? 'Delete for good' : 'Delete'}
                title={trash ? 'Delete for good' : 'Delete'}
              >
                <Trash2 size={20} />
              </button>
            </>
          }
        />
      )}
      {emptying && (
        <ConfirmDialog
          title="Empty the trash?"
          message={`All ${count.toLocaleString()} photos in the trash will be gone for good. This can't be undone.`}
          confirm="Empty trash"
          onClose={() => setEmptying(false)}
          onConfirm={async () => {
            await deleteForever((assets ?? []).map((a) => a.id))
          }}
        />
      )}
      {forever && (
        <ConfirmDialog
          title={forever.length === 1 ? 'Delete this photo for good?' : `Delete ${forever.length.toLocaleString()} photos for good?`}
          message="They will be gone from your server for good. This can't be undone."
          confirm="Delete for good"
          onClose={() => setForever(null)}
          onConfirm={async () => {
            const ids = forever
            if (await deleteForever(ids)) {
              selection.end()
              if (open && ids.includes(open)) leave(open)
            }
          }}
        />
      )}
    </main>
  )
}
