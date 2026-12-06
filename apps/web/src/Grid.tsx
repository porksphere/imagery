import type { AssetKind } from '@imagery/contracts'
import { CheckCircle2, Circle, Heart } from 'lucide-react'
import { useLayoutEffect, useState } from 'react'
import { ContextMenu, type MenuEntry } from './ContextMenu.tsx'
import { duration, placeholder } from './format.ts'
import type { Layout } from './justify.ts'
import { accountMedia, type Media } from './media.ts'

export const GAP = 4

/** One photo as a grid draws it, wherever its list came from. */
export interface GridItem {
  id: string
  version: string
  ratio: number
  thumbhash: string | null
  kind: AssetKind
  durationMs: number | null
  favorite: boolean
  /** A word at the tile's corner: in the trash, the days it has left. */
  note?: string
}

export function useWidth(ref: React.RefObject<HTMLElement | null>): number {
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

export const rowHeightFor = (width: number) => (width < 600 ? 120 : 220)

/**
 * Photos laid out in justified rows. Selecting, a click picks a photo rather than opening it, and
 * every tile shows whether it is picked, as Google Photos' web does. A right-click, where the page
 * says what one offers, opens that photo's menu in place of the browser's.
 */
export function TileGrid({
  items,
  layout,
  height,
  selecting,
  selected,
  onOpen,
  onToggle,
  menu,
  media = accountMedia,
}: {
  items: GridItem[] | null
  layout: Layout | null
  height: number
  selecting: boolean
  selected: ReadonlySet<string>
  onOpen: (id: string) => void
  onToggle: (id: string) => void
  menu?: (item: GridItem) => MenuEntry[]
  media?: Media
}) {
  const [held, setHeld] = useState<{ id: string; x: number; y: number } | null>(null)
  const heldItem = held && !selecting ? items?.find((i) => i.id === held.id) : undefined
  const entries = heldItem && menu ? menu(heldItem) : []
  return (
    <div className={`grid${selecting ? ' selecting' : ''}`} style={{ height }}>
      {items &&
        layout?.tiles.map((t) => {
          const item = items[t.index]!
          const hash = placeholder(item.thumbhash)
          const picked = selected.has(item.id)
          return (
            <button
              key={item.id}
              className={`tile${picked ? ' picked' : ''}${heldItem === item && entries.length > 0 ? ' held' : ''}`}
              style={{ left: t.x, top: t.y, width: t.width, height: t.height, backgroundImage: hash && `url(${hash})` }}
              onClick={() => (selecting ? onToggle(item.id) : onOpen(item.id))}
              onContextMenu={(e) => {
                if (selecting || !menu || menu(item).length === 0) return
                e.preventDefault()
                // From the keyboard there is no pointer, and browsers disagree on where they say it was.
                const r = e.currentTarget.getBoundingClientRect()
                const on = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
                setHeld({ id: item.id, x: on ? e.clientX : r.left + r.width / 2, y: on ? e.clientY : r.top + r.height / 2 })
              }}
              aria-label={item.kind === 'video' ? 'Video' : 'Photo'}
              aria-pressed={selecting ? picked : undefined}
            >
              <img
                src={media.thumbnail(item.id, item.version)}
                alt=""
                loading="lazy"
                decoding="async"
                onLoad={(e) => e.currentTarget.classList.add('loaded')}
              />
              {item.kind === 'video' && <span className="badge">{duration(item.durationMs)}</span>}
              {item.kind === 'live' && <span className="badge">LIVE</span>}
              {item.favorite && <Heart className="favorite" size={18} fill="currentColor" aria-label="Favorite" />}
              {item.note && <span className="note">{item.note}</span>}
              {selecting && (
                <span className="check" aria-hidden="true">
                  {picked ? <CheckCircle2 size={22} /> : <Circle size={22} />}
                </span>
              )}
            </button>
          )
        })}
      {held && entries.length > 0 && <ContextMenu at={held} entries={entries} onClose={() => setHeld(null)} />}
    </div>
  )
}

/** Picking photos: the set, and what turns it on and off. */
export function useSelection() {
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  return {
    selecting,
    selected,
    start: () => setSelecting(true),
    end: () => {
      setSelecting(false)
      setSelected(new Set())
    },
    toggle: (id: string) =>
      setSelected((current) => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
  }
}
