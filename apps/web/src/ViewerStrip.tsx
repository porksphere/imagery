import { useEffect, useRef } from 'react'
import { takenTitle } from './format.ts'
import type { Media } from './media.ts'

interface StripItem {
  id: string
  version: string
  takenLocal: string
}

/** From one thumbnail to the next, and how much further the one shown stands from its neighbours. */
const PITCH = 44
const APART = 10
/** How many are drawn either side: more than half the widest window holds. */
const REACH = 36
/** How far the wheel turns for one photo. */
const STEP = 60

/**
 * The photos either side of the one shown, small, along the bottom of the viewer, as the iPhone's
 * viewer has them: a click goes to one, and the wheel over them steps through. Each is placed by
 * how far it is from the one shown, so the row slides as the viewer moves on.
 */
export function ViewerStrip({ items, index, media, onNavigate }: { items: StripItem[]; index: number; media: Media; onNavigate: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const live = useRef({ items, index, onNavigate })
  useEffect(() => {
    live.current = { items, index, onNavigate }
  })

  useEffect(() => {
    const el = box.current
    if (!el) return
    let turned = 0
    // Not React's own listener, which is passive: the wheel here must not scroll the page behind.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      turned += e.deltaMode === 1 ? by * 16 : by
      const steps = Math.trunc(turned / STEP)
      if (steps === 0) return
      turned -= steps * STEP
      const now = live.current
      const to = now.items[Math.min(now.items.length - 1, Math.max(0, now.index + steps))]
      if (to && to.id !== now.items[now.index]?.id) now.onNavigate(to.id)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const from = Math.max(0, index - REACH)
  return (
    <div className="viewer-strip" ref={box}>
      {items.slice(from, index + REACH + 1).map((item, n) => {
        const away = from + n - index
        return (
          <button
            key={item.id}
            className={away === 0 ? 'current' : undefined}
            style={{ transform: `translateX(${away * PITCH + Math.sign(away) * APART}px)` }}
            onClick={() => onNavigate(item.id)}
            // The arrow keys already walk the photos; Tab shouldn't have to pass every one of these.
            tabIndex={-1}
            aria-label={takenTitle(item.takenLocal)}
            aria-current={away === 0 || undefined}
          >
            <img src={media.thumbnail(item.id, item.version)} alt="" loading="lazy" draggable={false} />
          </button>
        )
      })}
    </div>
  )
}
