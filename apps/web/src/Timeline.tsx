import type { TimelineBucket } from '@imagery/contracts'
import { Archive, Share2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddToAlbum } from './AlbumPicker.tsx'
import { applyOps, bucket as fetchBucket, buckets as fetchBuckets, newId } from './api.ts'
import { monthTitle } from './format.ts'
import { GAP, type GridItem, rowHeightFor, TileGrid, useSelection, useWidth } from './Grid.tsx'
import { estimateHeight, justify } from './justify.ts'
import { setArchived, setTrashed, useLibraryVersion } from './library.ts'
import { ShareDialog } from './ShareDialog.tsx'
import { Viewer, type ViewerItem } from './Viewer.tsx'

/** A month's photos as the grid draws them. */
function gridItems(b: TimelineBucket): GridItem[] {
  return b.ids.map((id, i) => ({
    id,
    version: b.versions[i]!,
    ratio: b.ratios[i] ?? 1,
    thumbhash: b.thumbhashes[i] ?? null,
    kind: b.kinds[i]!,
    durationMs: b.durations[i] ?? null,
    favorite: b.favorites[i]!,
  }))
}

export function Timeline() {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const rowHeight = rowHeightFor(width)
  const [months, setMonths] = useState<{ month: string; count: number }[] | null>(null)
  const [loaded, setLoaded] = useState<Record<string, TimelineBucket>>({})
  const [open, setOpen] = useState<string | null>(null)
  const requested = useRef(new Set<string>())
  const selection = useSelection()
  const [sharing, setSharing] = useState<string[] | null>(null)
  const version = useLibraryVersion()

  const refresh = useCallback(async () => {
    const { buckets } = await fetchBuckets()
    setMonths(buckets)
    // A month whose count moved is fetched again the next time it is on screen.
    setLoaded((current) => {
      const next = { ...current }
      for (const b of buckets) {
        if (next[b.month] && next[b.month]!.ids.length !== b.count) {
          delete next[b.month]
          requested.current.delete(b.month)
        }
      }
      return next
    })
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(refresh, 10_000)
    return () => clearInterval(timer)
  }, [refresh])

  // Archived or deleted here: the months on hand are read again at once, not at the next look.
  useEffect(() => {
    if (version === 0) return
    void refresh()
    for (const month of requested.current) {
      fetchBucket(month)
        .then((b) => setLoaded((now) => ({ ...now, [month]: b })))
        .catch(() => {})
    }
  }, [version, refresh])

  const load = useCallback((month: string) => {
    if (requested.current.has(month)) return
    requested.current.add(month)
    fetchBucket(month)
      .then((b) => setLoaded((current) => ({ ...current, [month]: b })))
      .catch(() => requested.current.delete(month))
  }, [])

  const items = useMemo<ViewerItem[]>(() => {
    const out: ViewerItem[] = []
    for (const { month } of months ?? []) {
      const b = loaded[month]
      if (!b) continue
      b.ids.forEach((id, i) =>
        out.push({ id, version: b.versions[i]!, kind: b.kinds[i]!, takenLocal: b.takenLocal[i]!, favorite: b.favorites[i]! }),
      )
    }
    return out
  }, [months, loaded])

  const setFavorite = useCallback((id: string, value: boolean) => {
    const flip = (to: boolean) =>
      setLoaded((current) => {
        const next = { ...current }
        for (const [month, b] of Object.entries(current)) {
          const i = b.ids.indexOf(id)
          if (i === -1) continue
          const favorites = [...b.favorites]
          favorites[i] = to
          next[month] = { ...b, favorites }
        }
        return next
      })
    flip(value)
    applyOps([{ type: 'SetFavorite', opId: newId(), assetId: id, value }])
      .then(({ results }) => results[0]?.status === 'rejected' && flip(!value))
      .catch(() => flip(!value))
  }, [])

  const picked = useMemo(() => [...selection.selected], [selection.selected])

  // A photo archived or deleted from the viewer leaves Photos: the viewer goes on to the next.
  const leaveWith = async (id: string, act: () => Promise<boolean>) => {
    const index = items.findIndex((i) => i.id === id)
    const next = items[index + 1] ?? items[index - 1]
    if (await act()) setOpen(next?.id ?? null)
  }

  return (
    <main className="timeline" ref={ref}>
      <div className="page-head">
        {selection.selecting ? (
          <>
            <button className="quiet icon" onClick={selection.end} aria-label="Cancel selection">
              <X size={20} />
            </button>
            <h1>{picked.length === 0 ? 'Select photos' : `${picked.length.toLocaleString()} selected`}</h1>
            <span className="spacer" />
            <button className="quiet icon labelled" disabled={picked.length === 0} onClick={() => setSharing(picked)}>
              <Share2 size={20} />
              <span>Share</span>
            </button>
            <AddToAlbum assetIds={picked} onDone={selection.end} />
            <button
              className="quiet icon labelled"
              disabled={picked.length === 0}
              onClick={async () => (await setArchived(picked, true)) && selection.end()}
            >
              <Archive size={20} />
              <span>Archive</span>
            </button>
            <button
              className="quiet icon labelled"
              disabled={picked.length === 0}
              onClick={async () => (await setTrashed(picked, true)) && selection.end()}
            >
              <Trash2 size={20} />
              <span>Delete</span>
            </button>
          </>
        ) : (
          <>
            <h1>Photos</h1>
            <span className="spacer" />
            {months && months.length > 0 && (
              <button className="quiet" onClick={selection.start}>
                Select
              </button>
            )}
          </>
        )}
      </div>
      {months?.length === 0 && (
        <div className="empty">
          <h2>No photos yet</h2>
          <p>Upload photos from this computer or drop them on the page, put them in your folder in the library, or back up a phone, and they appear here.</p>
        </div>
      )}
      {width > 0 &&
        months?.map(({ month, count }) => (
          <Month
            key={month}
            month={month}
            count={count}
            bucket={loaded[month]}
            width={width}
            rowHeight={rowHeight}
            onVisible={load}
            onOpen={setOpen}
            selecting={selection.selecting}
            selected={selection.selected}
            onToggle={selection.toggle}
          />
        ))}
      {open && (
        <Viewer
          items={items}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={setFavorite}
          actions={
            <>
              <AddToAlbum assetIds={[open]} dark />
              <button className="quiet icon on-dark" onClick={() => void leaveWith(open, () => setArchived([open], true))} aria-label="Archive" title="Archive">
                <Archive size={20} />
              </button>
              <button className="quiet icon on-dark" onClick={() => void leaveWith(open, () => setTrashed([open], true))} aria-label="Delete" title="Delete">
                <Trash2 size={20} />
              </button>
            </>
          }
        />
      )}
      {sharing && (
        <ShareDialog
          title={sharing.length === 1 ? '1 photo' : `${sharing.length.toLocaleString()} photos`}
          assetIds={sharing}
          onClose={() => {
            setSharing(null)
            selection.end()
          }}
        />
      )}
    </main>
  )
}

interface MonthProps {
  month: string
  count: number
  bucket: TimelineBucket | undefined
  width: number
  rowHeight: number
  onVisible: (month: string) => void
  onOpen: (id: string) => void
  selecting: boolean
  selected: ReadonlySet<string>
  onToggle: (id: string) => void
}

function Month({ month, count, bucket, width, rowHeight, onVisible, onOpen, selecting, selected, onToggle }: MonthProps) {
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && onVisible(month), { rootMargin: '1500px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [month, onVisible])

  const items = useMemo(() => (bucket ? gridItems(bucket) : null), [bucket])
  const layout = useMemo(() => (bucket ? justify(bucket.ratios, width, rowHeight, GAP) : null), [bucket, width, rowHeight])
  const height = layout?.height ?? estimateHeight(count, width, rowHeight, GAP)

  return (
    <section className="month" ref={ref}>
      <h2>{monthTitle(month)}</h2>
      <TileGrid
        items={items}
        layout={layout}
        height={height}
        selecting={selecting}
        selected={selected}
        onOpen={onOpen}
        onToggle={onToggle}
      />
    </section>
  )
}
