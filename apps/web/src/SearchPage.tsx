import type { AssetV1, SearchResults } from '@imagery/contracts'
import { placeLine } from '@imagery/places'
import { Archive, Download, Heart, HeartOff, ImageDown, Images, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddToAlbum, useAddToAlbumEntry } from './AlbumPicker.tsx'
import { change, newId, search, thumbnailUrl } from './api.ts'
import { grouped, type MenuEntry } from './ContextMenu.tsx'
import { GAP, type GridItem, rowHeightFor, TileGrid, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { saveToLibrary, setArchived, setTrashed, useLibraryVersion } from './library.ts'
import { accountMedia } from './media.ts'
import { linkTo } from './router.ts'
import { Viewer, type ViewerItem } from './Viewer.tsx'

const NO_SELECTION: ReadonlySet<string> = new Set()

/** A photo's place as one line, without its district: the place most results share is a town. */
function townLine(a: AssetV1): string | null {
  return a.place ? placeLine({ ...a.place, area: null }) : null
}

/**
 * A search's results, as Google Photos' web shows them: the albums whose names match, then the
 * photos matching every word, newest first, in the timeline's rows.
 */
export function SearchPage({ q }: { q: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const version = useLibraryVersion()
  const [results, setResults] = useState<{ q: string; found: SearchResults } | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(() => {
    if (!q.trim()) return
    void search(q)
      .then((found) => setResults({ q, found }))
      .catch(() => {})
  }, [q])
  useEffect(load, [load, version])

  const found = results?.q === q ? results.found : null
  const grid = useMemo<GridItem[]>(
    () =>
      (found?.assets ?? []).map((a) => ({
        id: a.id,
        version: a.version ?? a.checksum.slice(0, 12),
        ratio: a.width && a.height ? a.width / a.height : 1,
        thumbhash: a.thumbhash,
        kind: a.kind,
        durationMs: a.durationMs,
        favorite: a.favorite,
      })),
    [found],
  )
  const viewerItems = useMemo<ViewerItem[]>(
    () =>
      (found?.assets ?? []).map((a) => ({ id: a.id, version: a.version ?? a.checksum.slice(0, 12), kind: a.kind, takenLocal: a.takenLocal, favorite: a.favorite })),
    [found],
  )
  const rowHeight = rowHeightFor(width)
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])
  // The place most of the results share, said under the heading, as Google Photos titles a place's photos.
  const where = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of found?.assets ?? []) {
      const line = townLine(a)
      if (line) counts.set(line, (counts.get(line) ?? 0) + 1)
    }
    const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1])
    return top && top[1] > (found?.assets.length ?? 0) / 2 ? top[0] : null
  }, [found])

  const setFavorite = useCallback(
    (assetId: string, value: boolean) => {
      setResults((r) => r && { ...r, found: { ...r.found, assets: r.found.assets.map((a) => (a.id === assetId ? { ...a, favorite: value } : a)) } })
      change([{ type: 'SetFavorite', opId: newId(), assetId, value }]).catch(load)
    },
    [load],
  )
  const leaveWith = async (id: string, act: () => Promise<boolean>) => {
    const index = viewerItems.findIndex((v) => v.id === id)
    const next = viewerItems[index + 1] ?? viewerItems[index - 1]
    if (await act()) setOpen(next?.id ?? null)
  }

  const shared = useMemo(() => new Set((found?.assets ?? []).filter((a) => a.shared === true).map((a) => a.id)), [found])
  const adding = useAddToAlbumEntry()
  const menu = (item: GridItem): MenuEntry[] => {
    const mine = !shared.has(item.id)
    return grouped(
      [
        mine
          ? { label: item.favorite ? 'Unfavorite' : 'Favorite', icon: item.favorite ? HeartOff : Heart, run: () => setFavorite(item.id, !item.favorite) }
          : { label: 'Save to library', icon: ImageDown, run: () => void saveToLibrary([item.id]) },
        { label: 'Download', icon: Download, href: accountMedia.original(item.id) },
      ],
      [mine && adding.entry([item.id]), mine && { label: 'Archive', icon: Archive, run: () => void setArchived([item.id], true) }],
      [mine && { label: 'Delete', icon: Trash2, run: () => void setTrashed([item.id], true) }],
    )
  }

  const total = found?.total ?? 0
  const theirs = open ? shared.has(open) : false
  return (
    <main className="album-page" ref={ref}>
      <div className="page-head">
        <div className="album-title">
          <h1>{q}</h1>
          {found && <span className="hint">{total === 1 ? '1 photo' : `${total.toLocaleString()} photos`}</span>}
        </div>
      </div>
      {where && <p className="hint page-note">{where}</p>}
      {found && found.albums.length > 0 && (
        <div className="album-cards search-albums">
          {found.albums.map((a) => (
            <a key={a.id} className="album-card" {...linkTo(`/albums/${a.id}`)}>
              <span className="album-cover">
                {a.coverId ? <img src={thumbnailUrl(a.coverId, String(a.updatedAt))} alt="" loading="lazy" /> : <Images size={36} />}
              </span>
              <span className="album-name">{a.name}</span>
              <span className="album-count">{a.count === 1 ? '1 item' : `${a.count.toLocaleString()} items`}</span>
            </a>
          ))}
        </div>
      )}
      {found && total === 0 && found.albums.length === 0 && (
        <div className="empty">
          <h2>No results for “{q}”</h2>
          <p>Search by place, camera, file name, a month or a year, or words like “videos” and “favorites”.</p>
        </div>
      )}
      {layout && (
        <TileGrid
          items={grid}
          layout={layout}
          height={layout.height}
          selecting={false}
          selected={NO_SELECTION}
          onOpen={setOpen}
          onToggle={() => {}}
          menu={menu}
        />
      )}
      {found && total > found.assets.length && (
        <p className="hint centered">The newest {found.assets.length.toLocaleString()} are shown. Add a word to narrow it down.</p>
      )}
      {adding.dialog}
      {open && (
        <Viewer
          items={viewerItems}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={theirs ? undefined : setFavorite}
          subtitle={theirs ? 'Shared with you' : undefined}
          actions={
            theirs ? (
              <button className="quiet icon labelled on-dark" onClick={() => void saveToLibrary([open])}>
                <ImageDown size={20} />
                <span>Save to library</span>
              </button>
            ) : (
              <>
                <AddToAlbum assetIds={[open]} dark />
                <button className="quiet icon on-dark" onClick={() => void leaveWith(open, () => setArchived([open], true))} aria-label="Archive" title="Archive">
                  <Archive size={20} />
                </button>
                <button className="quiet icon on-dark" onClick={() => void leaveWith(open, () => setTrashed([open], true))} aria-label="Delete" title="Delete">
                  <Trash2 size={20} />
                </button>
              </>
            )
          }
        />
      )}
    </main>
  )
}
