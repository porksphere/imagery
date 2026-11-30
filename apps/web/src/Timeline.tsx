import type { TimelineBucket } from '@imagery/contracts'
import { Heart } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { applyOps, bucket as fetchBucket, buckets as fetchBuckets, thumbnailUrl } from './api.ts'
import { duration, monthTitle, placeholder } from './format.ts'
import { estimateHeight, justify } from './justify.ts'
import { Viewer, type ViewerItem } from './Viewer.tsx'

const GAP = 4

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

export function Timeline() {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const rowHeight = width < 600 ? 120 : 220
  const [months, setMonths] = useState<{ month: string; count: number }[] | null>(null)
  const [loaded, setLoaded] = useState<Record<string, TimelineBucket>>({})
  const [open, setOpen] = useState<string | null>(null)
  const requested = useRef(new Set<string>())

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
    applyOps([{ type: 'SetFavorite', opId: crypto.randomUUID(), assetId: id, value }])
      .then(({ results }) => results[0]?.status === 'rejected' && flip(!value))
      .catch(() => flip(!value))
  }, [])

  return (
    <main className="timeline" ref={ref}>
      {months?.length === 0 && (
        <div className="empty">
          <h2>No photos yet</h2>
          <p>Drop photos into your folder in the library, or back up a phone, and they appear here.</p>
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
          />
        ))}
      {open && <Viewer items={items} current={open} onNavigate={setOpen} onClose={() => setOpen(null)} onFavorite={setFavorite} />}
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
}

function Month({ month, count, bucket, width, rowHeight, onVisible, onOpen }: MonthProps) {
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && onVisible(month), { rootMargin: '1500px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [month, onVisible])

  const layout = useMemo(() => (bucket ? justify(bucket.ratios, width, rowHeight, GAP) : null), [bucket, width, rowHeight])
  const height = layout?.height ?? estimateHeight(count, width, rowHeight, GAP)

  return (
    <section className="month" ref={ref}>
      <h2>{monthTitle(month)}</h2>
      <div className="grid" style={{ height }}>
        {bucket &&
          layout?.tiles.map((t) => {
            const id = bucket.ids[t.index]!
            const kind = bucket.kinds[t.index]
            const hash = placeholder(bucket.thumbhashes[t.index] ?? null)
            return (
              <button
                key={id}
                className="tile"
                style={{ left: t.x, top: t.y, width: t.width, height: t.height, backgroundImage: hash && `url(${hash})` }}
                onClick={() => onOpen(id)}
                aria-label={kind === 'video' ? 'Video' : 'Photo'}
              >
                <img src={thumbnailUrl(id, bucket.versions[t.index]!)} alt="" loading="lazy" decoding="async" onLoad={(e) => e.currentTarget.classList.add('loaded')} />
                {kind === 'video' && <span className="badge">{duration(bucket.durations[t.index] ?? null)}</span>}
                {kind === 'live' && <span className="badge">LIVE</span>}
                {bucket.favorites[t.index] && <Heart className="favorite" size={18} fill="currentColor" aria-label="Favorite" />}
              </button>
            )
          })}
      </div>
    </section>
  )
}
