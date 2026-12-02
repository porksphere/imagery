import type { LinkAccess, ShareLink } from '@imagery/contracts'
import { Check, Copy, Eye, ImagePlus, Link2, Lock, TriangleAlert } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { createLink, linkUrl, links as fetchLinks, revokeLink, updateLink } from './api.ts'
import { Modal } from './Dialog.tsx'
import { toast } from './toast.tsx'

const DAY = 86_400_000
const ENDS = [
  { label: 'Never', days: null },
  { label: 'In a day', days: 1 },
  { label: 'In a week', days: 7 },
  { label: 'In 30 days', days: 30 },
] as const

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function linkSummary(link: ShareLink): string {
  const parts = [link.access === 'add' ? 'Can add photos' : 'Can view']
  if (link.expiresAt !== null) parts.push(link.expiresAt <= Date.now() ? 'Expired' : `Ends ${dateFormat.format(link.expiresAt)}`)
  if (!link.allowDownload) parts.push('No downloads')
  if (link.showLocation) parts.push('Shows places')
  if (link.access === 'add' && link.guests > 0) parts.push(link.guests === 1 ? '1 person added' : `${link.guests} people added`)
  return parts.join(' · ')
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|[^.]+$|.+\.local$|.+\.lan$|.+\.home\.arpa$)/

/** A link made at a home address reaches only people on the same network, and says so. */
export const homeOnly = (link: ShareLink) => link.url === null && PRIVATE_HOST.test(location.hostname)

/** Copies text, even over plain http, where a browser keeps the clipboard API from a page. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  if (!copied) throw new Error("the browser wouldn't copy")
}

export function CopyLink({ link }: { link: ShareLink }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="quiet icon labelled"
      onClick={async () => {
        try {
          await copyText(linkUrl(link))
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch (err) {
          toast(`Couldn't copy the link: ${err instanceof Error ? err.message : String(err)}`)
        }
      }}
    >
      {copied ? <Check size={18} /> : <Copy size={18} />}
      <span>{copied ? 'Copied' : 'Copy link'}</span>
    </button>
  )
}

export function HomeOnlyNote({ many = false }: { many?: boolean }) {
  return (
    <p className="share-note">
      <TriangleAlert size={16} aria-hidden="true" />
      <span>
        {many ? 'These links work' : 'This link works'} only on your home network. An admin can set the server's public address in Settings, and
        links are then made from it.
      </span>
    </p>
  )
}

export interface LinkFormValues {
  access: LinkAccess
  allowDownload: boolean
  showLocation: boolean
  ends: number | null
  /** A new password, '' to keep the one there is, or null to have none. */
  password: string | null
}

/** What a link allows: the same form for a new link and for changing one. */
export function LinkForm({
  initial,
  hasPassword,
  submit,
  onSubmit,
  onCancel,
}: {
  initial: LinkFormValues
  hasPassword: boolean
  submit: string
  onSubmit: (values: LinkFormValues) => Promise<void>
  onCancel?: () => void
}) {
  const [values, setValues] = useState(initial)
  const [askPassword, setAskPassword] = useState(hasPassword)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<LinkFormValues>) => setValues((v) => ({ ...v, ...patch }))

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (askPassword && !hasPassword && !values.password) return setError('Type the password the page should ask for.')
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ ...values, password: askPassword ? (values.password ?? '') : null })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="link-form" onSubmit={send}>
      <fieldset className="access">
        <legend>People with the link can</legend>
        <label className={values.access === 'view' ? 'chosen' : undefined}>
          <input type="radio" name="access" checked={values.access === 'view'} onChange={() => set({ access: 'view' })} />
          <Eye size={18} aria-hidden="true" />
          <span>
            <strong>View</strong>
            <small>Look at the photos and play the videos</small>
          </span>
        </label>
        <label className={values.access === 'add' ? 'chosen' : undefined}>
          <input
            type="radio"
            name="access"
            checked={values.access === 'add'}
            onChange={() => set({ access: 'add', ends: values.ends ?? (initial.access === 'add' ? initial.ends : 30) })}
          />
          <ImagePlus size={18} aria-hidden="true" />
          <span>
            <strong>Add photos</strong>
            <small>Also add their own, and remove only what they added</small>
          </span>
        </label>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={values.allowDownload} onChange={(e) => set({ allowDownload: e.target.checked })} />
        <span>Allow downloads of the originals</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={values.showLocation} onChange={(e) => set({ showLocation: e.target.checked })} />
        <span>Show where the photos were taken</span>
      </label>
      <label className="row">
        <span>Link ends</span>
        <select value={values.ends === null ? 'never' : String(values.ends)} onChange={(e) => set({ ends: e.target.value === 'never' ? null : Number(e.target.value) })}>
          {ENDS.map((end) => (
            <option key={end.label} value={end.days === null ? 'never' : String(end.days)}>
              {end.label}
            </option>
          ))}
          {values.ends !== null && !ENDS.some((end) => end.days === values.ends) && <option value={String(values.ends)}>As it is</option>}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={askPassword} onChange={(e) => setAskPassword(e.target.checked)} />
        <span>Ask for a password</span>
      </label>
      {askPassword && (
        <input
          type="password"
          autoComplete="new-password"
          placeholder={hasPassword ? 'Leave empty to keep the password' : 'Password'}
          value={values.password ?? ''}
          onChange={(e) => set({ password: e.target.value })}
          aria-label="Password"
        />
      )}
      {values.allowDownload && !values.showLocation && (
        <p className="hint">Downloaded originals still carry where they were taken, inside the file.</p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        {onCancel && (
          <button type="button" className="quiet" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {submit}
        </button>
      </div>
    </form>
  )
}

/** The form's ends, in days from now, as an instant for the server. */
const endsAt = (values: LinkFormValues): number | null => (values.ends === null ? null : Date.now() + values.ends * DAY)

export function formValues(link: ShareLink): LinkFormValues {
  const days = link.expiresAt === null ? null : Math.max(1, Math.round((link.expiresAt - link.createdAt) / DAY))
  return { access: link.access, allowDownload: link.allowDownload, showLocation: link.showLocation, ends: days, password: '' }
}

export async function saveLink(link: ShareLink, values: LinkFormValues): Promise<ShareLink> {
  // Left as it was, a link's end stays where it was set, not moved on from today.
  const ends = formValues(link).ends === values.ends ? link.expiresAt : endsAt(values)
  return updateLink(link.id, {
    access: values.access,
    allowDownload: values.allowDownload,
    showLocation: values.showLocation,
    expiresAt: ends,
    ...(values.password === null ? { password: null } : values.password ? { password: values.password } : {}),
  })
}

/**
 * Share: a link to an album, or to a few photos, which may let people look or also add photos, and
 * the album's links so far, to copy again or turn off.
 */
export function ShareDialog({ title, albumId, assetIds, onClose }: { title: string; albumId?: string; assetIds?: string[]; onClose: () => void }) {
  const [existing, setExisting] = useState<ShareLink[] | null>(albumId ? null : [])
  const [made, setMade] = useState<ShareLink | null>(null)
  const [creating, setCreating] = useState(!albumId)

  useEffect(() => {
    if (!albumId) return
    void fetchLinks(albumId).then(({ links }) => {
      setExisting(links)
      if (links.length === 0) setCreating(true)
    })
  }, [albumId])

  const create = async (values: LinkFormValues) => {
    const link = await createLink({
      ...(albumId ? { albumId } : { assetIds: assetIds! }),
      access: values.access,
      allowDownload: values.allowDownload,
      showLocation: values.showLocation,
      expiresAt: endsAt(values),
      password: values.password || null,
    })
    setMade(link)
    setCreating(false)
    setExisting((list) => [link, ...(list ?? [])])
    void copyText(linkUrl(link)).then(
      () => toast('Link copied'),
      () => {},
    )
  }

  return (
    <Modal title={`Share ${title}`} onClose={onClose}>
      <div className="share-dialog">
        {made && (
          <div className="made-link">
            <input readOnly value={linkUrl(made)} onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
            <CopyLink link={made} />
          </div>
        )}
        {made && homeOnly(made) && <HomeOnlyNote />}
        {creating ? (
          <LinkForm
            initial={{ access: 'view', allowDownload: true, showLocation: false, ends: null, password: null }}
            hasPassword={false}
            submit="Create link"
            onSubmit={create}
            onCancel={existing && existing.length > 0 ? () => setCreating(false) : onClose}
          />
        ) : (
          <>
            {existing && existing.length > 0 && (
              <ul className="link-list">
                {existing.map((link) => (
                  <li key={link.id}>
                    {link.hasPassword ? <Lock size={18} aria-label="Has a password" /> : <Link2 size={18} aria-hidden="true" />}
                    <span className="link-summary">{linkSummary(link)}</span>
                    <CopyLink link={link} />
                    <button
                      className="quiet small"
                      onClick={async () => {
                        await revokeLink(link.id)
                        setExisting((list) => list?.filter((l) => l.id !== link.id) ?? null)
                        if (made?.id === link.id) setMade(null)
                        toast('Link turned off')
                      }}
                    >
                      Turn off
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="dialog-actions">
              <button className="quiet" onClick={onClose}>
                Done
              </button>
              {albumId && (
                <button
                  className="primary"
                  onClick={() => {
                    setMade(null)
                    setCreating(true)
                  }}
                >
                  New link
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
