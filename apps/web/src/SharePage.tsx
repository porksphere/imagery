import { type ShareView, WellKnown, federation } from '@imagery/contracts'
import { Download, ImagePlus, Smartphone, Trash2, UserPlus } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, share } from './api.ts'
import { Modal, PromptDialog } from './Dialog.tsx'
import { GAP, type GridItem, rowHeightFor, TileGrid, useWidth } from './Grid.tsx'
import { justify } from './justify.ts'
import { shareMedia } from './media.ts'
import { toast, Toasts } from './toast.tsx'
import { DropTarget, UploadButton, UploadTray } from './Uploads.tsx'
import { onLinkUploads } from './upload.ts'
import { Viewer, type ViewerItem } from './Viewer.tsx'
import { Mark, Wordmark } from './Wordmark.tsx'

type State = { kind: 'loading' } | { kind: 'gone'; title: string; detail: string } | { kind: 'locked' } | { kind: 'open'; view: ShareView }

const NONE = new Set<string>()
// An iPad asks for the desktop site and says it is a Mac, which has no touch screen.
const onIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
const count = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/**
 * A link's page, for anyone holding it, with no account: the album, its photos in the viewer, a
 * download where the link allows one, and adding photos where it lets people add them.
 */
export function SharePage({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' })

  const load = useCallback(async () => {
    try {
      setState({ kind: 'open', view: await share.view(token) })
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.detail.passwordRequired) setState({ kind: 'locked' })
      else if (err instanceof ApiError && err.status === 410) setState({ kind: 'gone', title: 'This link has expired', detail: 'Ask whoever sent it for a new one.' })
      else if (err instanceof ApiError && err.status === 404)
        setState({ kind: 'gone', title: "This link doesn't work", detail: 'It may have been turned off. Ask whoever sent it for a new one.' })
      else if (err instanceof ApiError && err.status === 429) setState({ kind: 'gone', title: 'Too many tries', detail: 'Wait a few minutes, then reload the page.' })
      else setState((s) => (s.kind === 'open' ? s : { kind: 'gone', title: "The album couldn't be opened", detail: 'Check your connection and reload the page.' }))
    }
  }, [token])

  useEffect(() => {
    void load()
    const off = onLinkUploads(() => void load())
    // Others add photos too: the page reads the album again now and then while it is open.
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), 30_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [load])

  const name = state.kind === 'open' ? state.view.name : null
  useEffect(() => {
    document.title = name ? `${name} · Imagery` : 'Imagery'
  }, [name])

  if (state.kind === 'loading') return null
  if (state.kind === 'locked') return <Unlock token={token} onUnlocked={() => void load()} />
  if (state.kind === 'gone') {
    return (
      <main className="share-gone">
        <Wordmark />
        <h1>{state.title}</h1>
        <p>{state.detail}</p>
      </main>
    )
  }

  return <OpenShare token={token} view={state.view} reload={load} />
}

function OpenShare({ token, view: v, reload }: { token: string; view: ShareView; reload: () => Promise<void> }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  const [open, setOpen] = useState<string | null>(null)
  const [naming, setNaming] = useState(false)
  const [joining, setJoining] = useState(false)
  const media = useMemo(() => shareMedia(token), [token])

  const grid = useMemo<GridItem[]>(
    () =>
      v.assets.map((a) => ({
        id: a.id,
        version: a.version,
        ratio: a.width && a.height ? a.width / a.height : 1,
        thumbhash: a.thumbhash,
        kind: a.kind,
        durationMs: a.durationMs,
        favorite: false,
      })),
    [v],
  )
  const viewerItems = useMemo<ViewerItem[]>(
    () => v.assets.map((a) => ({ id: a.id, version: a.version, kind: a.kind, takenLocal: a.takenLocal, favorite: false })),
    [v],
  )
  const rowHeight = rowHeightFor(width)
  const layout = useMemo(() => (width > 0 ? justify(grid.map((g) => g.ratio), width, rowHeight, GAP) : null), [grid, width, rowHeight])

  const current = v.assets.find((a) => a.id === open)
  const canAdd = v.access === 'add'
  const target = canAdd && v.guest ? ({ kind: 'link', token } as const) : null

  return (
    <div className="share-page">
      <header className="bar">
        <Wordmark />
        <span className="spacer" />
        {v.joinable && (
          <button className="quiet icon labelled" onClick={() => setJoining(true)}>
            <UserPlus size={20} />
            <span>Join album</span>
          </button>
        )}
        {canAdd &&
          (target ? (
            <UploadButton target={target} label="Add photos" />
          ) : (
            <button className="quiet icon labelled" onClick={() => setNaming(true)}>
              <ImagePlus size={20} />
              <span>Add photos</span>
            </button>
          ))}
      </header>
      <main className="share-album" ref={ref}>
        <div className="share-title">
          <h1>{v.name}</h1>
          <p className="hint">
            Shared by {v.owner} · {count(v.assets.length)}
            {v.guest && ` · You're adding as ${v.guest.name}`}
          </p>
          {onIOS && (
            <a className="open-app" href={`imagery://link?url=${encodeURIComponent(location.href)}`}>
              <Smartphone size={16} aria-hidden="true" />
              Open in the Imagery app
            </a>
          )}
        </div>
        {v.assets.length === 0 && (
          <div className="empty">
            <h2>Nothing here yet</h2>
            {canAdd && <p>Add photos and videos from this device, or drop them on the page.</p>}
          </div>
        )}
        {layout && <TileGrid items={grid} layout={layout} height={layout.height} selecting={false} selected={NONE} onOpen={setOpen} onToggle={() => {}} media={media} />}
      </main>
      {open && current && (
        <Viewer
          items={viewerItems}
          current={open}
          onNavigate={setOpen}
          onClose={() => setOpen(null)}
          media={media}
          subtitle={[current.yours ? 'Added by you' : `Added by ${current.addedBy}`, current.place && [current.place.city, current.place.country].filter(Boolean).join(', ')]
            .filter(Boolean)
            .join(' · ')}
          actions={
            <>
              {v.allowDownload && (
                <a className="quiet icon on-dark" href={media.original(open, true)} aria-label="Download" title="Download">
                  <Download size={20} />
                </a>
              )}
              {current.yours && (
                <button
                  className="quiet icon on-dark"
                  aria-label="Remove what you added"
                  title="Remove what you added"
                  onClick={async () => {
                    const index = viewerItems.findIndex((i) => i.id === open)
                    const next = viewerItems[index + 1] ?? viewerItems[index - 1]
                    try {
                      await share.remove(token, open)
                      setOpen(next && next.id !== open ? next.id : null)
                      toast('Removed')
                      await reload()
                    } catch (err) {
                      toast(`Couldn't remove it: ${err instanceof Error ? err.message : String(err)}`)
                    }
                  }}
                >
                  <Trash2 size={20} />
                </button>
              )}
            </>
          }
        />
      )}
      {naming && (
        <PromptDialog
          title="Your name"
          placeholder="So everyone knows who added what"
          confirm="Continue"
          onClose={() => setNaming(false)}
          onSubmit={async (name) => {
            const { guest } = await share.join(token, name)
            await reload()
            toast(
              guest.name === name.trim()
                ? 'Now choose photos, or drop them on the page'
                : `Someone here already goes by ${name.trim()}, so you're ${guest.name}`,
            )
          }}
        />
      )}
      {joining && <JoinDialog token={token} onClose={() => setJoining(false)} />}
      <UploadTray />
      <DropTarget target={target} into={v.name} />
      <Toasts />
    </div>
  )
}

/** The server an Imagery address belongs to, as its domain answers for it. */
async function serverOf(address: string): Promise<string> {
  const at = address.lastIndexOf('@')
  const name = address.slice(0, at)
  const domain = address.slice(at + 1).toLowerCase()
  if (domain === location.host) return location.origin
  let res: Response
  try {
    res = await fetch(`https://${domain}${federation.wellKnown}?user=${encodeURIComponent(name)}`, { headers: { accept: 'application/json' } })
  } catch {
    throw new Error(`${domain} doesn't answer for Imagery.`)
  }
  if (res.status === 404) throw new Error(`There's no ${address}. Check it under Settings → Sharing on your own Imagery.`)
  const known = WellKnown.safeParse(res.ok ? await res.json().catch(() => null) : null)
  if (!known.success) throw new Error(`${domain} doesn't answer for Imagery.`)
  return known.data.server.replace(/\/+$/, '')
}

/**
 * Joins the album from the visitor's own Imagery: their address names their server, which this
 * page sends them to with the link, to sign in there and join it as someone it is shared with.
 */
function JoinDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const link = `${location.origin}/s/${token}`
  const joinAt = (server: string) => `${server}/join?link=${encodeURIComponent(link)}`
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const typed = address.trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(typed) && !/^[^@\s]+@localhost(:\d+)?$/.test(typed)) return setError('An Imagery address looks like name@photos.example.com.')
    setBusy(true)
    setError(null)
    try {
      location.assign(joinAt(await serverOf(typed)))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <Modal title="Join this album" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="hint">With an Imagery of your own, the album joins your other albums there and stays up to date on every device. Your address is under Settings → Sharing.</p>
        <input
          autoFocus
          inputMode="email"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="you@photos.example.com"
          aria-label="Your Imagery address"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        {error && <p className="error">{error}</p>}
        <p className="hint">
          Your account is on this server? <a href={joinAt(location.origin)}>Sign in here</a>
        </p>
        <div className="dialog-actions">
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || address.trim() === ''}>
            Continue
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Unlock({ token, onUnlocked }: { token: string; onUnlocked: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await share.unlock(token, password)
      onUnlocked()
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403 ? "That isn't the password." : err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <main className="signin">
      <form onSubmit={submit}>
        <Mark size={56} />
        <h1>Imagery</h1>
        <p className="hint">This album asks for a password.</p>
        <input type="password" autoFocus autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={busy || password === ''}>
          Open
        </button>
      </form>
    </main>
  )
}
