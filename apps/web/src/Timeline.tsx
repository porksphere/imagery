import type { PartnerLibrary, TimelineBucket, TimelinePart } from '@imagery/contracts'
import { Archive, Download, Heart, HeartOff, ImageDown, LogOut, Share2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddToAlbum, useAddToAlbumEntry } from './AlbumPicker.tsx'
import { applyOps, bucket, buckets, newId, partBucket, partBuckets, partnerBucket, partnerBuckets } from './api.ts'
import { grouped, type MenuEntry } from './ContextMenu.tsx'
import { ConfirmDialog } from './Dialog.tsx'
import { dayTitle, monthTitle } from './format.ts'
import { GAP, type GridItem, rowHeightFor, TileGrid, useSelection, useWidth } from './Grid.tsx'
import { estimateHeight, justify } from './justify.ts'
import { saveToLibrary, setArchived, setFavorites, setTrashed, useLibraryVersion } from './library.ts'
import { accountMedia } from './media.ts'
import { showInPhotos, stopSeeing } from './partners.ts'
import { navigate } from './router.ts'
import { ShareDialog } from './ShareDialog.tsx'
import { toast } from './toast.tsx'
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

const PARTS: Record<TimelinePart, { title: string; none: string; hint: string }> = {
  favorites: { title: 'Favorites', none: 'No favorites yet', hint: 'Photos you give a heart are kept together here.' },
  videos: { title: 'Videos', none: 'No videos yet', hint: 'The videos in your Photos are kept together here.' },
}

/**
 * Photos, newest first by month; or a part of them, the favorites or the videos; or, given a
 * partner's library shared with the account, that library the same way. A partner's photo, in
 * any of them, can be saved but not changed.
 */
export function Timeline({ partner, part }: { partner?: PartnerLibrary; part?: TimelinePart }) {
  const partnerId = partner?.person.id
  const fetchBuckets = useCallback(() => (partnerId ? partnerBuckets(partnerId) : part ? partBuckets(part) : buckets()), [partnerId, part])
  const fetchBucket = useCallback(
    (month: string) => (partnerId ? partnerBucket(partnerId, month) : part ? partBucket(part, month) : bucket(month)),
    [partnerId, part],
  )
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const rowHeight = rowHeightFor(width)
  const [months, setMonths] = useState<{ month: string; count: number }[] | null>(null)
  const [loaded, setLoaded] = useState<Record<string, TimelineBucket>>({})
  const [open, setOpen] = useState<string | null>(null)
  const requested = useRef(new Set<string>())
  const selection = useSelection()
  const [sharing, setSharing] = useState<string[] | null>(null)
  const [leaving, setLeaving] = useState(false)
  const version = useLibraryVersion()

  const onHand = useRef(loaded)
  useEffect(() => {
    onHand.current = loaded
  }, [loaded])
  // While a photo is open the months keep what they had: the heart taken off a favorite would
  // otherwise take the photo out from under the viewer a few seconds later.
  const viewing = useRef(false)

  const refresh = useCallback(async () => {
    const { buckets } = await fetchBuckets()
    setMonths(buckets)
    if (viewing.current) return
    // A month on hand whose count moved is read again, and shows what it had until then: dropped
    // to wait for its next coming on screen, a month already there stayed empty.
    for (const b of buckets) {
      const have = onHand.current[b.month]
      if (!have || have.ids.length === b.count) continue
      fetchBucket(b.month)
        .then((fresh) => setLoaded((now) => ({ ...now, [b.month]: fresh })))
        .catch(() => {})
    }
  }, [fetchBuckets, fetchBucket])

  useEffect(() => {
    void refresh()
    const timer = setInterval(refresh, 10_000)
    return () => clearInterval(timer)
  }, [refresh])

  const viewed = open !== null
  useEffect(() => {
    viewing.current = viewed
    if (!viewed) void refresh()
  }, [viewed, refresh])

  // Archived or deleted here: the months on hand are read again at once, not at the next look.
  useEffect(() => {
    if (version === 0) return
    void refresh()
    for (const month of requested.current) {
      fetchBucket(month)
        .then((b) => setLoaded((now) => ({ ...now, [month]: b })))
        .catch(() => {})
    }
  }, [version, refresh, fetchBucket])

  const load = useCallback(
    (month: string) => {
      if (requested.current.has(month)) return
      requested.current.add(month)
      fetchBucket(month)
        .then((b) => setLoaded((current) => ({ ...current, [month]: b })))
        .catch(() => requested.current.delete(month))
    },
    [fetchBucket],
  )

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

  /** Whose each photo on hand is, where it is someone else's. */
  const sharedBy = useMemo(() => {
    const out = new Map<string, string>()
    for (const b of Object.values(loaded)) b.sharedBy?.forEach((name, i) => name !== null && out.set(b.ids[i]!, name))
    return out
  }, [loaded])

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
  const pickedMine = picked.filter((id) => !sharedBy.has(id))
  const hearted = useMemo(() => new Set(items.filter((i) => i.favorite).map((i) => i.id)), [items])
  // Off only where every one picked has it, as one button for a mixed pick has to choose.
  const unfavorite = pickedMine.length > 0 && pickedMine.every((id) => hearted.has(id))
  const pickedTheirs = picked.filter((id) => sharedBy.has(id))
  const theirs = open ? sharedBy.get(open) : undefined

  const adding = useAddToAlbumEntry()
  const menu = (item: GridItem): MenuEntry[] => {
    const mine = !sharedBy.has(item.id)
    return grouped(
      [
        mine
          ? { label: item.favorite ? 'Unfavorite' : 'Favorite', icon: item.favorite ? HeartOff : Heart, run: () => setFavorite(item.id, !item.favorite) }
          : { label: 'Save to library', icon: ImageDown, run: () => void saveToLibrary([item.id]) },
        { label: 'Download', icon: Download, href: accountMedia.original(item.id) },
        mine && { label: 'Share', icon: Share2, run: () => setSharing([item.id]) },
      ],
      [mine && adding.entry([item.id]), mine && { label: 'Archive', icon: Archive, run: () => void setArchived([item.id], true) }],
      [mine && { label: 'Delete', icon: Trash2, run: () => void setTrashed([item.id], true) }],
    )
  }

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
            {pickedTheirs.length > 0 && (
              <button
                className="quiet icon labelled"
                onClick={async () => {
                  await saveToLibrary(pickedTheirs)
                  selection.end()
                }}
              >
                <ImageDown size={20} />
                <span>Save to library</span>
              </button>
            )}
            {!partner && (
              <>
                <button className="quiet icon labelled" disabled={pickedMine.length === 0} onClick={() => setSharing(pickedMine)}>
                  <Share2 size={20} />
                  <span>Share</span>
                </button>
                <button
                  className="quiet icon labelled"
                  disabled={pickedMine.length === 0}
                  onClick={async () => (await setFavorites(pickedMine, !unfavorite)) && selection.end()}
                >
                  {unfavorite ? <HeartOff size={20} /> : <Heart size={20} />}
                  <span>{unfavorite ? 'Unfavorite' : 'Favorite'}</span>
                </button>
                <AddToAlbum assetIds={pickedMine} onDone={selection.end} />
                <button
                  className="quiet icon labelled"
                  disabled={pickedMine.length === 0}
                  onClick={async () => (await setArchived(pickedMine, true)) && selection.end()}
                >
                  <Archive size={20} />
                  <span>Archive</span>
                </button>
                <button
                  className="quiet icon labelled"
                  disabled={pickedMine.length === 0}
                  onClick={async () => (await setTrashed(pickedMine, true)) && selection.end()}
                >
                  <Trash2 size={20} />
                  <span>Delete</span>
                </button>
              </>
            )}
          </>
        ) : partner ? (
          <>
            <div className="album-title">
              <h1 title={partner.person.address ?? undefined}>{partner.person.name}</h1>
              <span className="hint">
                {partner.count === 1 ? '1 item' : `${partner.count.toLocaleString()} items`} · Their library, shared with you
                {partner.since ? ` from ${dayTitle(partner.since)}` : ''}
              </span>
            </div>
            <span className="spacer" />
            {months && months.length > 0 && (
              <button className="quiet" onClick={selection.start}>
                Select
              </button>
            )}
            <label className="toggle" title="Their photos in your Photos, beside your own">
              <input
                type="checkbox"
                checked={partner.inPhotos}
                onChange={async (e) => {
                  const on = e.target.checked
                  try {
                    await showInPhotos(partner.person.id, on)
                    toast(on ? `${partner.person.name}'s photos are in your Photos` : `${partner.person.name}'s photos are only here now`)
                  } catch (err) {
                    toast(`Couldn't change it: ${err instanceof Error ? err.message : String(err)}`)
                  }
                }}
              />
              <span>Show in Photos</span>
            </label>
            <button className="quiet icon labelled" onClick={() => setLeaving(true)}>
              <LogOut size={18} />
              <span>Stop seeing</span>
            </button>
          </>
        ) : (
          <>
            <h1>{part ? PARTS[part].title : 'Photos'}</h1>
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
          <h2>{part ? PARTS[part].none : 'No photos yet'}</h2>
          {part ? (
            <p>{PARTS[part].hint}</p>
          ) : partner ? (
            <p>
              {partner.person.name} has no photos{partner.since ? ` from ${dayTitle(partner.since)} on` : ''} yet. They appear here as {partner.person.name} adds them.
            </p>
          ) : (
            <p>Upload photos from this computer or drop them on the page, put them in your folder in the library, or back up a phone, and they appear here.</p>
          )}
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
            menu={menu}
          />
        ))}
      {open && (
        <Viewer
          items={items}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          onFavorite={theirs ? undefined : setFavorite}
          subtitle={theirs && !partner ? `Shared by ${theirs}` : undefined}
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
      {adding.dialog}
      {leaving && partner && (
        <ConfirmDialog
          title={`Stop seeing ${partner.person.name}'s library?`}
          message={`Their photos leave your Photos and this page. Photos you saved stay in your library. ${partner.person.name} can share it with you again.`}
          confirm="Stop seeing"
          onClose={() => setLeaving(false)}
          onConfirm={async () => {
            await stopSeeing(partner.person.id)
            navigate('/')
          }}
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
  menu: (item: GridItem) => MenuEntry[]
}

function Month({ month, count, bucket, width, rowHeight, onVisible, onOpen, selecting, selected, onToggle, menu }: MonthProps) {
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
        menu={menu}
      />
    </section>
  )
}
