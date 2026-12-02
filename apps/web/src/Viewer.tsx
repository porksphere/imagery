import type { AssetKind } from '@imagery/contracts'
import { ChevronLeft, ChevronRight, Heart, X } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'
import { takenTitle } from './format.ts'
import { accountMedia, type Media } from './media.ts'

export interface ViewerItem {
  id: string
  version: string
  kind: AssetKind
  takenLocal: string
  favorite: boolean
}

interface ViewerProps {
  items: ViewerItem[]
  current: string
  onNavigate: (id: string) => void
  onClose: () => void
  /** Absent where favorites aren't the viewer's to change, as on a link's page. */
  onFavorite?: (id: string, value: boolean) => void
  /** More of the bar's buttons, for what the list it was opened from can do to a photo. */
  actions?: ReactNode
  /** A line under the date: who added the photo, on a link's page. */
  subtitle?: string
  media?: Media
}

export function Viewer({ items, current, onNavigate, onClose, onFavorite, actions, subtitle, media = accountMedia }: ViewerProps) {
  const index = items.findIndex((i) => i.id === current)
  const item = items[index]
  const prev = items[index - 1]
  const next = items[index + 1]

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing a name, or answering a dialog, isn't steering the viewer.
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, dialog'))) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && prev) onNavigate(prev.id)
      else if (e.key === 'ArrowRight' && next) onNavigate(next.id)
      else if (e.key === 'f' && item && onFavorite) onFavorite(item.id, !item.favorite)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [item, prev, next, onNavigate, onClose, onFavorite])

  if (!item) return null
  return (
    <div className="viewer" role="dialog" aria-modal="true">
      <div className="viewer-bar">
        <button className="quiet icon" onClick={onClose} aria-label="Close">
          <X size={22} />
        </button>
        <span className="viewer-title">
          {takenTitle(item.takenLocal)}
          {subtitle && <small>{subtitle}</small>}
        </span>
        <span className="spacer" />
        {actions}
        {onFavorite && (
          <button
            className={`quiet icon${item.favorite ? ' on' : ''}`}
            onClick={() => onFavorite(item.id, !item.favorite)}
            aria-label={item.favorite ? 'Remove from favorites' : 'Add to favorites'}
            aria-pressed={item.favorite}
          >
            <Heart size={22} fill={item.favorite ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>
      {item.kind === 'video' ? (
        <video key={item.id} src={media.original(item.id)} poster={media.preview(item.id, item.version)} controls autoPlay />
      ) : (
        <img key={item.id} src={media.preview(item.id, item.version)} alt="" />
      )}
      {prev && (
        <button className="nav prev" onClick={() => onNavigate(prev.id)} aria-label="Previous">
          <ChevronLeft size={32} />
        </button>
      )}
      {next && (
        <button className="nav next" onClick={() => onNavigate(next.id)} aria-label="Next">
          <ChevronRight size={32} />
        </button>
      )}
    </div>
  )
}
