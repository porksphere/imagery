import { ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** One row of a right-click menu. */
export interface MenuEntry {
  label: string
  icon: LucideIcon
  run?: () => void
  /** A file the row downloads, in place of something it does. */
  href?: string
  /** Rows shown in the menu's place once this one is chosen: the albums under Add to album. */
  more?: MenuEntry[]
  /** The first of a group: a line is drawn above it. */
  apart?: boolean
}

/** Rows in groups, with a line between each two that have any. */
export const grouped = (...groups: (MenuEntry | false | null | undefined)[][]): MenuEntry[] =>
  groups
    .map((group) => group.filter((entry): entry is MenuEntry => !!entry))
    .filter((group) => group.length > 0)
    .flatMap((group, g) => group.map((entry, i) => (g > 0 && i === 0 ? { ...entry, apart: true } : entry)))

const EDGE = 8

/**
 * A menu where the pointer was, kept inside the window. It goes on a choice, a click or a second
 * right-click anywhere else, Escape, or the page moving under it.
 */
export function ContextMenu({ at, entries, onClose }: { at: { x: number; y: number }; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const inside = (opened !== null && entries.find((entry) => entry.label === opened && entry.more)) || null
  const shown = inside?.more ?? entries

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    setPlace({
      left: Math.max(EDGE, Math.min(at.x, window.innerWidth - width - EDGE)),
      top: Math.max(EDGE, Math.min(at.y, window.innerHeight - height - EDGE)),
    })
  }, [at.x, at.y, shown.length])

  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    const from = document.activeElement
    ref.current?.focus()
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close.current()
    }
    const gone = () => close.current()
    document.addEventListener('mousedown', outside, true)
    // A long list of albums scrolls inside the menu; anything else scrolling moves the photo away.
    window.addEventListener('scroll', outside, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('resize', gone)
    window.addEventListener('blur', gone)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', gone)
      window.removeEventListener('blur', gone)
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true })
    }
  }, [])

  const rows = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  const onKey = (e: ReactKeyboardEvent) => {
    const list = rows()
    const i = list.indexOf(document.activeElement as HTMLElement)
    const to =
      e.key === 'ArrowDown' ? (i + 1) % list.length : e.key === 'ArrowUp' ? (i <= 0 ? list.length - 1 : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null
    if (to !== null) {
      e.preventDefault()
      list[to]?.focus()
    } else if (e.key === 'ArrowLeft' && inside) {
      e.preventDefault()
      setOpened(null)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }

  const choose = (entry: MenuEntry) => {
    if (entry.more) {
      setOpened(entry.label)
      ref.current?.focus()
      return
    }
    onClose()
    entry.run?.()
  }

  return createPortal(
    <div
      ref={ref}
      className="menu context"
      role="menu"
      tabIndex={-1}
      style={place ?? { left: at.x, top: at.y }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
    >
      {inside && (
        <button role="menuitem" className="menu-item menu-back" onClick={() => setOpened(null)}>
          <ChevronLeft size={18} />
          {inside.label}
        </button>
      )}
      <div className="menu-scroll">
        {shown.map((entry, i) => {
          const Icon = entry.icon
          const body = (
            <>
              <Icon size={18} />
              <span className="menu-name">{entry.label}</span>
              {entry.more && <ChevronRight className="menu-more" size={16} />}
            </>
          )
          return (
            <div key={`${i}:${entry.label}`} className={entry.apart ? 'menu-apart' : undefined} role="none">
              {entry.href ? (
                <a role="menuitem" className="menu-item" href={entry.href} download onClick={onClose}>
                  {body}
                </a>
              ) : (
                <button
                  role="menuitem"
                  className="menu-item"
                  aria-haspopup={entry.more ? 'menu' : undefined}
                  onClick={() => choose(entry)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowRight' || !entry.more) return
                    e.preventDefault()
                    choose(entry)
                  }}
                >
                  {body}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>,
    document.body,
  )
}
