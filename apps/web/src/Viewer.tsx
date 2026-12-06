import { api, type AssetKind, type AssetV1 } from '@imagery/contracts'
import { ChevronLeft, ChevronRight, Download, FileDown, Heart, Undo2, X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { asset as fetchAsset, change, newId } from './api.ts'
import { ConfirmDialog } from './Dialog.tsx'
import { takenTitle } from './format.ts'
import { libraryChanged } from './library.ts'
import { accountMedia, type Media } from './media.ts'
import { toast } from './toast.tsx'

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

  // A list says nothing of a photo's edit, so the viewer asks about the one it is on. Only of the
  // account's own routes: a link's page is never shown that a photo was edited.
  const account = media === accountMedia
  const [fetched, setFetched] = useState<AssetV1 | null>(null)
  const [reverting, setReverting] = useState(false)
  const id = item?.id
  useEffect(() => {
    if (!account || !id) return
    let wanted = true
    fetchAsset(id).then(
      (a) => wanted && setFetched(a),
      () => {},
    )
    return () => {
      wanted = false
    }
  }, [account, id])
  const shown = fetched?.id === id ? fetched : null
  const edited = shown?.edited === true && shown.deletedAt === null

  // The server draws a reverted photo again from its original a moment later, and only then do its
  // pictures have a new address: told sooner, every list would be handed the edit's again.
  const reverted = async (assetId: string, from: string) => {
    try {
      let now = await fetchAsset(assetId)
      for (let tries = 0; now.version === from && tries < 20; tries++) {
        await new Promise((done) => setTimeout(done, 500))
        now = await fetchAsset(assetId)
      }
      setFetched((current) => (current?.id === assetId ? now : current))
    } finally {
      libraryChanged()
      toast('Reverted to the original')
    }
  }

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
  // Newer than the list's where the photo was just reverted.
  const version = shown?.version ?? item.version
  return (
    <div className="viewer" role="dialog" aria-modal="true">
      <div className="viewer-bar">
        <button className="quiet icon" onClick={onClose} aria-label="Close">
          <X size={22} />
        </button>
        <span className="viewer-title">
          {takenTitle(item.takenLocal)}
          {(edited || subtitle) && <small>{[edited && 'Edited', subtitle].filter(Boolean).join(' · ')}</small>}
        </span>
        <span className="spacer" />
        {edited && (
          <>
            <button className="quiet icon labelled on-dark" onClick={() => setReverting(true)} title="Revert to the original">
              <Undo2 size={20} />
              <span>Revert</span>
            </button>
            <a className="quiet icon labelled on-dark" href={`${api.original(item.id)}?unedited`} download title="Download the original, as it was before the edit">
              <FileDown size={20} />
              <span>Original</span>
            </a>
          </>
        )}
        {account && (
          <a className="quiet icon on-dark" href={media.original(item.id)} download aria-label="Download" title="Download">
            <Download size={20} />
          </a>
        )}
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
        <video key={`${item.id}-${version}`} src={media.original(item.id)} poster={media.preview(item.id, version)} controls autoPlay />
      ) : (
        <img key={item.id} src={media.preview(item.id, version)} alt="" />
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
      {reverting && shown && (
        <ConfirmDialog
          title="Revert to the original?"
          message="The photo goes back to how it was taken, here and for everyone it is shared with. The edit is kept in the library folder's trash for 30 days, then removed."
          confirm="Revert"
          onClose={() => setReverting(false)}
          onConfirm={async () => {
            await change([{ type: 'RevertToOriginal', opId: newId(), assetId: shown.id }])
            void reverted(shown.id, version)
          }}
        />
      )}
    </div>
  )
}
