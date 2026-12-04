import type { JoinPreview } from '@imagery/contracts'
import { Link2 } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { joinAlbum } from './albums.ts'
import { ApiError, previewJoin } from './api.ts'
import { linkTo, navigate } from './router.ts'
import { toast } from './toast.tsx'

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: JoinPreview; password?: string }
  | { kind: 'failed'; title: string; detail: string; lookable?: boolean }

const count = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/** A server's words as a sentence, leaving a host name that starts one as it is. */
function sentence(text: string): string {
  const first = text.split(' ', 1)[0] ?? ''
  const capped = first.includes('.') ? text : text.charAt(0).toUpperCase() + text.slice(1)
  return /[.!?]$/.test(capped) ? capped : `${capped}.`
}

function failure(err: unknown): State {
  const detail = err instanceof Error ? sentence(err.message) : String(err)
  if (!(err instanceof ApiError)) return { kind: 'failed', title: "The album couldn't be joined", detail, lookable: true }
  if (err.status === 410) return { kind: 'failed', title: 'This link has expired', detail: 'Ask whoever sent it for a new one.' }
  if (err.status === 404 && err.message === 'this link has been turned off, or never was') return { kind: 'failed', title: "This link doesn't work", detail }
  if (err.status === 403 || err.status === 404) return { kind: 'failed', title: "This album can't be joined", detail, lookable: true }
  if (err.status === 409 && err.message === 'this album is yours') return { kind: 'failed', title: 'This album is yours', detail: 'It is among your albums already.' }
  if (err.status === 429) return { kind: 'failed', title: 'Too many tries', detail: 'Wait a few minutes, then try again.' }
  return { kind: 'failed', title: "The album couldn't be joined", detail, lookable: true }
}

/**
 * A link someone sent, opened on the account's own server to join its album (docs/SHARING.md →
 * Joining from a link): what it is and who shares it, its password if it has one, then Join, which
 * puts it among the albums shared with the account.
 */
export function JoinPage({ link }: { link: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    previewJoin(link).then(
      (preview) => live && setState({ kind: 'ready', preview }),
      (err: unknown) => live && setState(failure(err)),
    )
    return () => {
      live = false
    }
  }, [link])

  useEffect(() => {
    document.title = 'Join an album · Imagery'
  }, [])

  if (state.kind === 'loading') return null

  if (state.kind === 'failed') {
    return (
      <div className="join-page">
        <h1>{state.title}</h1>
        <p className="hint">{state.detail}</p>
        {state.lookable && /^https?:\/\//.test(link) && (
          <a className="open-app" href={link}>
            <Link2 size={16} aria-hidden="true" />
            Open the link to look at it
          </a>
        )}
      </div>
    )
  }

  const { preview } = state
  const where = preview.server ? ` on ${preview.server}` : ''

  if (preview.name === null) {
    const unlock = async (e: FormEvent) => {
      e.preventDefault()
      setBusy(true)
      setError(null)
      try {
        setState({ kind: 'ready', preview: await previewJoin(link, password), password })
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) setError("That isn't the password.")
        else setState(failure(err))
      }
      setBusy(false)
    }
    return (
      <form className="join-page" onSubmit={unlock}>
        <h1>Join an album{where}</h1>
        <p className="hint">This album asks for a password.</p>
        <input type="password" autoFocus autoComplete="off" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <a className="quiet" {...linkTo('/albums')}>
            Cancel
          </a>
          <button type="submit" className="primary" disabled={busy || password === ''}>
            Continue
          </button>
        </div>
      </form>
    )
  }

  const join = async () => {
    setBusy(true)
    setError(null)
    try {
      const id = await joinAlbum(link, state.password)
      toast(`Joined “${preview.name}”`)
      navigate(`/albums/${id}`)
    } catch (err) {
      setError(err instanceof Error ? sentence(err.message) : String(err))
      setBusy(false)
    }
  }
  const owner = preview.owner ? `${preview.owner.name}${preview.owner.address ? ` (${preview.owner.address})` : ''}` : 'Someone'
  return (
    <div className="join-page">
      <h1>Join “{preview.name}”?</h1>
      <p className="hint">
        Shared by {owner}
        {where} · {count(preview.count ?? 0)}
      </p>
      <p>
        {preview.access === 'add' ? 'You can look at it and add photos of your own.' : 'You can look at it, and save its photos to your library.'} It stays among the albums
        shared with you on every device, even once the link is turned off, until you leave it or {preview.owner?.name ?? 'its owner'} takes you out.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <a className="quiet" {...linkTo('/albums')}>
          Cancel
        </a>
        <button className="primary" onClick={() => void join()} disabled={busy}>
          Join
        </button>
      </div>
    </div>
  )
}
