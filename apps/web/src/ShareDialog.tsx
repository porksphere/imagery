import type { AlbumMember, AlbumV1, LinkAccess, Person, PersonAccess, ShareLink } from '@imagery/contracts'
import { Check, Copy, Eye, ImagePlus, Link2, Lock, TriangleAlert, UserRound } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { createLink, linkUrl, links as fetchLinks, people as fetchPeople, revokeLink, shareAddress, sharePerson, unsharePerson, updateLink } from './api.ts'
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

const ACCESS: { value: PersonAccess; label: string }[] = [
  { value: 'view', label: 'Can view' },
  { value: 'add', label: 'Can add photos' },
]

/**
 * Who an album is shared with, here or on other servers, what each may do, and sharing it with
 * another: by name for an account on this server, or by address for someone anywhere.
 */
function People({ albumId, initial, onChanged }: { albumId: string; initial: AlbumMember[]; onChanged?: () => void }) {
  const [members, setMembers] = useState(initial)
  const [everyone, setEveryone] = useState<Person[] | null>(null)
  const [you, setYou] = useState<Person | null>(null)
  const [adding, setAdding] = useState('')
  const [access, setAccess] = useState<PersonAccess>('view')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void fetchPeople().then(({ people, you }) => {
      setEveryone(people)
      setYou(you ?? null)
    })
  }, [])

  const changed = (album: AlbumV1) => {
    setMembers(album.sharedWith ?? [])
    onChanged?.()
  }
  const setMemberAccess = async (member: AlbumMember, next: PersonAccess) => {
    try {
      changed(await sharePerson(albumId, member.id, next))
    } catch (err) {
      toast(`Couldn't change what ${member.name} can do: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const remove = async (member: AlbumMember) => {
    try {
      await unsharePerson(albumId, member.id)
      setMembers((list) => list.filter((m) => m.id !== member.id))
      onChanged?.()
      toast(member.pending ? `${member.name} is no longer invited` : `${member.name} is no longer in the album`)
    } catch (err) {
      toast(`Couldn't remove ${member.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const others = (everyone ?? []).filter((p) => !members.some((m) => m.id === p.id))
  const share = async (e: FormEvent) => {
    e.preventDefault()
    const typed = adding.trim()
    if (!typed) return
    const here = others.find((p) => p.name.toLowerCase() === typed.toLowerCase() || p.address === typed.toLowerCase())
    if (!here && !typed.includes('@')) return setError(`Nobody here is called ${typed}. For someone on another server, type their address, like name@photos.example.com.`)
    setBusy(true)
    setError(null)
    try {
      const album = here ? await sharePerson(albumId, here.id, access) : await shareAddress(albumId, typed, access)
      changed(album)
      setAdding('')
      const added = album.sharedWith?.find((m) => (here ? m.id === here.id : m.address === typed.toLowerCase()))
      if (added?.pending) toast(`Invited ${added.name}. The album shows for them once they accept.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="share-people">
      <h3 className="share-section">People</h3>
      {members.length > 0 && (
        <ul className="person-list">
          {members.map((m) => (
            <li key={m.id}>
              <UserRound size={18} aria-hidden="true" />
              <span className="person-name">
                <span>
                  {m.name}
                  {m.pending && <span className="person-tag">Invited</span>}
                </span>
                {m.address && <small>{m.address}</small>}
              </span>
              <select value={m.access} onChange={(e) => void setMemberAccess(m, e.target.value as PersonAccess)} aria-label={`What ${m.name} can do`}>
                {ACCESS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
              <button className="quiet small" onClick={() => void remove(m)} title="The photos they added leave the album with them">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="person-add" onSubmit={share}>
        <input
          list="share-people"
          value={adding}
          onChange={(e) => {
            setAdding(e.target.value)
            setError(null)
          }}
          placeholder={others.length > 0 ? 'Name or address' : 'Address, like name@photos.example.com'}
          aria-label="Person to share with"
          autoComplete="off"
          spellCheck={false}
        />
        <datalist id="share-people">
          {others.map((p) => (
            <option key={p.id} value={p.name}>
              {p.address ?? ''}
            </option>
          ))}
        </datalist>
        <select value={access} onChange={(e) => setAccess(e.target.value as PersonAccess)} aria-label="What they can do">
          {ACCESS.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
        <button type="submit" className="primary" disabled={!adding.trim() || busy}>
          Share
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {you && (
        <p className="hint">
          {you.address
            ? `To share with someone on another Imagery server, type their address. Yours is ${you.address}.`
            : 'Sharing with someone on another server needs this server’s public address, which an admin sets in Settings.'}
        </p>
      )}
    </section>
  )
}

/**
 * Share: an album with people, here or on other servers, and a link to an album or to a few photos, which may
 * let people look or also add photos, with the album's links so far, to copy again or turn off.
 */
export function ShareDialog({
  title,
  albumId,
  assetIds,
  sharedWith,
  onPeopleChanged,
  onClose,
}: {
  title: string
  albumId?: string
  assetIds?: string[]
  sharedWith?: AlbumMember[]
  onPeopleChanged?: () => void
  onClose: () => void
}) {
  const [existing, setExisting] = useState<ShareLink[] | null>(albumId ? null : [])
  const [made, setMade] = useState<ShareLink | null>(null)
  const [creating, setCreating] = useState(!albumId)

  useEffect(() => {
    if (!albumId) return
    void fetchLinks(albumId).then(({ links }) => setExisting(links))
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
            onCancel={albumId ? () => setCreating(false) : onClose}
          />
        ) : (
          <>
            {albumId && <People albumId={albumId} initial={sharedWith ?? []} onChanged={onPeopleChanged} />}
            {albumId && <h3 className="share-section">Links</h3>}
            {albumId && existing?.length === 0 && <p className="hint">Anyone with a link can look, or add photos too if it lets them.</p>}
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
