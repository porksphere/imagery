import { api, type AssetKind, type AssetV1 } from '@imagery/contracts'
import { classify } from '@imagery/contracts/files'
import { placeTitle } from '@imagery/places'
import { ChevronLeft, ChevronRight, Download, FileDown, Heart, Info, Play, SlidersHorizontal, Square, Undo2, X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { asset as fetchAsset, change, newId } from './api.ts'
import { ConfirmDialog } from './Dialog.tsx'
import { Editor } from './Editor.tsx'
import { takenTitle } from './format.ts'
import { libraryChanged } from './library.ts'
import { accountMedia, type Media } from './media.ts'
import { toast } from './toast.tsx'
import { ViewerInfo } from './ViewerInfo.tsx'
import { elsewhere, ViewerPhoto } from './ViewerPhoto.tsx'
import { ViewerStrip } from './ViewerStrip.tsx'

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

/** The files a browser draws itself, so the photo's own can stand in for its preview when zoomed. */
const DRAWN = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
/** The longest side of the preview the server makes; a photo no larger has nothing more to show. */
const PREVIEW_LONG_SIDE = 2048

// Kept from one photo to the next, and from one opening of the viewer to the next, as the panel
// in Google Photos is.
let infoWanted = false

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
  const [editing, setEditing] = useState(false)
  const [info, setInfo] = useState(infoWanted)
  // The Live Photo that is playing, by its id: going to another photo stops it.
  const [moving, setMoving] = useState<string | null>(null)
  const showInfo = (value: boolean) => {
    infoWanted = value
    setInfo(value)
  }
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
  // The editor draws from a picture's own data: not a video's, nor a RAW's, which is not what is seen of it.
  const editable = account && shown !== null && shown.deletedAt === null && !shown.shared && !shown.partner && shown.kind !== 'video' && classify(shown.path) === 'image'

  // The server draws an edited or reverted photo again a moment later, and only then do its
  // pictures have a new address: told sooner, every list would be handed the old ones again.
  const redrawn = async (assetId: string, from: string, said: string) => {
    try {
      let now = await fetchAsset(assetId)
      for (let tries = 0; now.version === from && tries < 20; tries++) {
        await new Promise((done) => setTimeout(done, 500))
        now = await fetchAsset(assetId)
      }
      setFetched((current) => (current?.id === assetId ? now : current))
    } finally {
      libraryChanged()
      toast(said)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing a name, answering a dialog or editing the photo isn't steering the viewer.
      if (editing || elsewhere(e) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && prev) onNavigate(prev.id)
      else if (e.key === 'ArrowRight' && next) onNavigate(next.id)
      else if (e.key === 'f' && item && onFavorite) onFavorite(item.id, !item.favorite)
      else if (e.key === 'i' && account) showInfo(!info)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [item, prev, next, onNavigate, onClose, onFavorite, account, info, editing])

  if (!item) return null
  // Newer than the list's where the photo was just reverted.
  const version = shown?.version ?? item.version
  const under = [shown?.place && placeTitle({ ...shown.place, area: shown.place.area ?? null }), edited && 'Edited', subtitle].filter(Boolean)
  const playing = moving === item.id
  const larger = shown !== null && DRAWN.has(shown.mime) && Math.max(shown.width ?? 0, shown.height ?? 0) > PREVIEW_LONG_SIDE
  return (
    <div className="viewer" role="dialog" aria-modal="true">
      <div className={`viewer-stage${items.length > 1 ? ' stripped' : ''}`}>
        <div className="viewer-bar">
          <button className="quiet icon" onClick={onClose} aria-label="Close">
            <X size={22} />
          </button>
          <span className="viewer-title">
            {takenTitle(item.takenLocal)}
            {under.length > 0 && <small>{under.join(' · ')}</small>}
          </span>
          {item.kind === 'live' && (
            <button className={`live-pill${playing ? ' lit' : ''}`} onClick={() => setMoving(playing ? null : item.id)} title={playing ? 'Stop' : 'Play the Live Photo'}>
              {playing ? <Square size={11} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
              LIVE
            </button>
          )}
          <span className="spacer" />
          {editable && (
            <button className="quiet icon labelled on-dark" onClick={() => setEditing(true)} title="Edit">
              <SlidersHorizontal size={20} />
              <span>Edit</span>
            </button>
          )}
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
          {account && (
            <button className={`quiet icon on-dark${info ? ' lit' : ''}`} onClick={() => showInfo(!info)} aria-label="Info" aria-pressed={info} title="Info (i)">
              <Info size={20} />
            </button>
          )}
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
          <ViewerPhoto
            key={`${item.id}-${version}`}
            src={media.preview(item.id, version)}
            full={larger ? `${media.original(item.id)}?v=${version}` : undefined}
            fullWidth={shown?.width}
            motion={playing ? media.motion(item.id) : undefined}
            onMotionEnd={(failed) => {
              setMoving(null)
              if (failed) toast("This browser can't play this Live Photo's video")
            }}
          />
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
        {items.length > 1 && <ViewerStrip items={items} index={index} media={media} onNavigate={onNavigate} />}
      </div>
      {info && shown && <ViewerInfo asset={shown} onChanged={setFetched} onClose={() => showInfo(false)} />}
      {reverting && shown && (
        <ConfirmDialog
          title="Revert to the original?"
          message="The photo goes back to how it was taken, here and for everyone it is shared with. The edit is kept in the library folder's trash for 30 days, then removed."
          confirm="Revert"
          onClose={() => setReverting(false)}
          onConfirm={async () => {
            await change([{ type: 'RevertToOriginal', opId: newId(), assetId: shown.id }])
            void redrawn(shown.id, version, 'Reverted to the original')
          }}
        />
      )}
      {editing && shown && (
        <Editor
          assetId={shown.id}
          onClose={() => setEditing(false)}
          onSaved={(said) => {
            setEditing(false)
            void redrawn(shown.id, version, said)
          }}
        />
      )}
    </div>
  )
}
