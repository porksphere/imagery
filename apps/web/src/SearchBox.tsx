import type { SearchSuggestions } from '@imagery/contracts'
import { Calendar, Camera, Images, type LucideIcon, MapPin, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { suggestions } from './api.ts'
import { navigate } from './router.ts'

interface Row {
  key: string
  icon: LucideIcon
  title: string
  subtitle?: string
  count: number
  to: string
  /** The heading it stands under, on the first of its kind. */
  heading?: string
}

const searchFor = (q: string) => `/search?q=${encodeURIComponent(q)}`

function rowsOf(text: string, s: SearchSuggestions): Row[] {
  const rows: Row[] = []
  const typed = text.trim()
  if (typed && s.photos > 0) {
    const n = s.photos.toLocaleString()
    rows.push({ key: 'all', icon: Search, title: s.photos === 1 ? 'See the 1 photo' : `See all ${n} photos`, count: s.photos, to: searchFor(typed) })
  }
  const section = (heading: string, icon: LucideIcon, list: { title: string; subtitle?: string; count: number; to: string }[]) =>
    list.forEach((item, i) => rows.push({ ...item, key: `${heading}:${item.title}:${item.subtitle ?? ''}`, icon, heading: i === 0 ? heading : undefined }))
  section('Places', MapPin, s.places.map((p) => ({ ...p, to: searchFor(p.q) })))
  section('Dates', Calendar, s.dates.map((d) => ({ ...d, to: searchFor(d.q) })))
  section('Cameras', Camera, s.cameras.map((c) => ({ ...c, to: searchFor(c.q) })))
  section('Albums', Images, s.albums.map((a) => ({ title: a.name, count: a.count, to: `/albums/${a.id}` })))
  return rows
}

/**
 * The search field, and under it while it is being used what the words typed so far could mean, as
 * the iPhone's search tab offers it: how many photos match, and the places, dates, cameras and
 * albums they name, each with its count. Before anything is typed, the places with the most photos.
 * Enter searches the words as typed; a row opens what it names.
 */
export function SearchBox({ q }: { q: string }) {
  const [text, setText] = useState(q)
  const [open, setOpen] = useState(false)
  const [found, setFound] = useState<{ text: string; s: SearchSuggestions } | null>(null)
  const [active, setActive] = useState(-1)
  const form = useRef<HTMLFormElement>(null)
  const list = useId()

  useEffect(() => {
    if (!open) return
    let wanted = true
    // Asked once the typing pauses; what was offered stays until the answer comes.
    const timer = setTimeout(
      () =>
        void suggestions(text)
          .then((s) => {
            if (!wanted) return
            setFound({ text, s })
            setActive(-1)
          })
          .catch(() => {}),
      text.trim() ? 150 : 0,
    )
    return () => {
      wanted = false
      clearTimeout(timer)
    }
  }, [open, text])

  const rows = open && found ? rowsOf(found.text, found.s) : []
  const go = (to: string) => {
    setOpen(false)
    ;(document.activeElement as HTMLElement | null)?.blur()
    navigate(to)
  }

  return (
    <form
      ref={form}
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        const picked = rows[active]
        if (picked) go(picked.to)
        else if (text.trim()) go(searchFor(text.trim()))
      }}
      onBlur={(e) => {
        if (!form.current?.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <Search size={18} aria-hidden="true" />
      <input
        name="q"
        type="search"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            // Left to itself a search field empties on Escape; here it first puts the suggestions away.
            e.preventDefault()
            setOpen(false)
          } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length > 0) {
            e.preventDefault()
            setOpen(true)
            // Past either end is the field itself again: Enter then searches the words as typed.
            setActive((at) => (e.key === 'ArrowDown' ? (at + 2) % (rows.length + 1) : (at + rows.length + 1) % (rows.length + 1)) - 1)
          }
        }}
        placeholder="Search places, cameras, dates, albums"
        aria-label="Search your photos"
        role="combobox"
        aria-expanded={rows.length > 0}
        aria-controls={list}
        aria-activedescendant={rows[active] ? `${list}-${active}` : undefined}
        autoComplete="off"
      />
      {rows.length > 0 && (
        <div className="suggestions" id={list} role="listbox" aria-label="Suggestions">
          {rows.map((row, i) => {
            const Icon = row.icon
            return (
              <div key={row.key} role="none">
                {row.heading && <div className="suggestions-heading">{row.heading}</div>}
                <div
                  id={`${list}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`menu-item${i === active ? ' active' : ''}`}
                  // The field keeps the keyboard: a press here must not take the focus from it.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => setActive(i)}
                  onClick={() => go(row.to)}
                >
                  <Icon size={18} />
                  <span className="menu-name">
                    {row.title}
                    {row.subtitle && <span className="suggestion-where">{row.subtitle}</span>}
                  </span>
                  {row.key !== 'all' && <span className="menu-count">{row.count.toLocaleString()}</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </form>
  )
}
