import type { Account, LibraryStatus, ServerInfo, User } from '@imagery/contracts'
import { KeyRound, RefreshCw, UserPlus } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import {
  accounts as fetchAccounts,
  changePassword,
  checkPlaces,
  confirmMissing,
  createAccount,
  libraryStatus,
  saveServerSettings,
  scanNow,
  serverInfo,
  setAccountPassword,
} from './api.ts'
import { FormDialog } from './Dialog.tsx'
import { formatBytes } from './format.ts'
import { toast } from './toast.tsx'

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** "2 Dec 2026" for a list's version, which is the day it was published. */
function listDate(version: string | null): string {
  if (!version) return 'Not downloaded yet'
  if (version === 'built-in') return 'The copy built into the server'
  const [y, m, d] = version.split('-').map(Number)
  return y && m && d ? dateFormat.format(new Date(y, m - 1, d)) : version
}

function ago(at: number | null): string {
  return at ? timeFormat.format(at) : 'Never'
}

const MIN_PASSWORD = 8
const passwordsMatch = (v: Record<string, string>) =>
  v.password!.length < MIN_PASSWORD ? `A password has at least ${MIN_PASSWORD} characters.` : v.password !== v.again ? "The two passwords don't match." : null

function Section({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="settings-section">
      <h2>{title}</h2>
      <div className="settings-card">{children}</div>
      {footer && <p className="settings-footer">{footer}</p>}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-label">{label}</span>
      <span className="settings-value">{children}</span>
    </div>
  )
}

const stateText: Record<LibraryStatus['state'], string> = {
  online: 'Online',
  offline: "Can't be found: nothing is changed while it's away",
  needs_confirmation: 'Waiting for you: many photos went missing at once',
}

/**
 * Settings: your account for everyone; and for an admin the library's health, the list places are
 * named by, the disk, and the server's accounts.
 */
export function SettingsPage({ user }: { user: User }) {
  const [status, setStatus] = useState<LibraryStatus | null>(null)
  const [info, setInfo] = useState<ServerInfo | null>(null)
  const [people, setPeople] = useState<Account[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [placesNote, setPlacesNote] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'own' } | { kind: 'new' } | { kind: 'reset'; account: Account } | null>(null)

  const load = useCallback(async () => {
    setStatus(await libraryStatus())
    if (!user.isAdmin) return
    setInfo(await serverInfo())
    setPeople((await fetchAccounts()).accounts)
  }, [user.isAdmin])

  useEffect(() => {
    void load().catch(() => {})
    const timer = setInterval(() => void load().catch(() => {}), 5000)
    return () => clearInterval(timer)
  }, [load])

  const places = status?.places
  const check = async () => {
    setChecking(true)
    setPlacesNote(null)
    try {
      const result = await checkPlaces()
      setPlacesNote(
        result.newer
          ? `Downloaded the list of ${listDate(result.version)}; ${result.renamed.toLocaleString()} ${result.renamed === 1 ? 'photo was' : 'photos were'} named again.`
          : 'The list is up to date.',
      )
      await load()
    } catch (err) {
      setPlacesNote(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="settings-page">
      <div className="page-head">
        <h1>Settings</h1>
      </div>

      <Section title="Your account">
        <Row label="Name">
          {user.name}
          {user.isAdmin && <span className="badge">Admin</span>}
        </Row>
        <Row label="Folder">{user.folder}</Row>
        <div className="settings-actions">
          <button className="quiet icon labelled" onClick={() => setDialog({ kind: 'own' })}>
            <KeyRound size={18} />
            <span>Change password</span>
          </button>
        </div>
      </Section>

      {user.isAdmin && status && (
        <Section
          title="Library"
          footer="Imagery watches the folder, and looks through all of it every 15 minutes as well; Scan Now looks at once."
        >
          <Row label="Folder">{info?.libraryRoot ?? '…'}</Row>
          <Row label="State">{stateText[status.state]}</Row>
          <Row label="Photos and videos">{status.assets.toLocaleString()}</Row>
          <Row label="Processing">{status.pendingJobs > 0 ? `${status.pendingJobs.toLocaleString()} waiting` : 'Done'}</Row>
          {status.missing > 0 && <Row label="Missing from the folder">{status.missing.toLocaleString()}</Row>}
          {status.unassignedFiles > 0 && <Row label="Outside any account's folder">{status.unassignedFiles.toLocaleString()} files</Row>}
          {info && info.freeBytes !== null && info.totalBytes !== null && (
            <Row label="Disk">
              {formatBytes(info.freeBytes)} free of {formatBytes(info.totalBytes)}
              <span className="meter" aria-hidden="true">
                <span style={{ width: `${(1 - info.freeBytes / Math.max(1, info.totalBytes)) * 100}%` }} />
              </span>
            </Row>
          )}
          <Row label="Last scanned">{ago(status.lastScanAt)}</Row>
          <div className="settings-actions">
            {status.state === 'needs_confirmation' && (
              <button
                className="quiet labelled"
                onClick={async () => {
                  await confirmMissing()
                  toast(`Moved ${status.waitingToTrash.toLocaleString()} missing photos to the trash`)
                  await load()
                }}
              >
                Move the {status.waitingToTrash.toLocaleString()} missing to the trash
              </button>
            )}
            <button
              className="quiet icon labelled"
              onClick={async () => {
                await scanNow()
                toast('Scanning the library folder')
              }}
            >
              <RefreshCw size={18} />
              <span>Scan Now</span>
            </button>
          </div>
        </Section>
      )}

      {user.isAdmin && info && <PublicAddress current={info.publicUrl} onSaved={() => void load()} />}

      {places && (
        <Section
          title="Place names"
          footer={
            placesNote ??
            places.error ??
            "Photos are named from GeoNames' list of the world's towns and cities, downloaded once a month from Imagery's own release. Nothing about your photos is sent anywhere to name them."
          }
        >
          <Row label="GeoNames list">{listDate(places.version)}</Row>
          <Row label="Last checked">{ago(places.checkedAt)}</Row>
          {user.isAdmin && (
            <div className="settings-actions">
              <button className="quiet icon labelled" disabled={checking} onClick={() => void check()}>
                <RefreshCw size={18} className={checking ? 'spin' : undefined} />
                <span>{checking ? 'Checking…' : 'Check for Update'}</span>
              </button>
            </div>
          )}
        </Section>
      )}

      {user.isAdmin && people && (
        <Section
          title="Accounts"
          footer="Each account keeps its photos in its own folder of the library. A new password signs out every phone and browser using the account."
        >
          <table className="accounts">
            <thead>
              <tr>
                <th>Name</th>
                <th>Folder</th>
                <th className="number">Photos</th>
                <th className="number">Signed in</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {people.map((a) => (
                <tr key={a.id}>
                  <td>
                    {a.name}
                    {a.isAdmin && <span className="badge">Admin</span>}
                  </td>
                  <td>{a.folder}</td>
                  <td className="number">{a.assets.toLocaleString()}</td>
                  <td className="number">{a.sessions.toLocaleString()}</td>
                  <td className="number">
                    <button className="quiet small" onClick={() => setDialog({ kind: 'reset', account: a })}>
                      Set password
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="settings-actions">
            <button className="quiet icon labelled" onClick={() => setDialog({ kind: 'new' })}>
              <UserPlus size={18} />
              <span>Add account</span>
            </button>
          </div>
        </Section>
      )}

      {dialog?.kind === 'own' && (
        <FormDialog
          title="Change password"
          hint="Your other phones and browsers will be signed out."
          fields={[
            { name: 'current', label: 'Current password', type: 'password', autoComplete: 'current-password' },
            { name: 'password', label: 'New password', type: 'password', autoComplete: 'new-password' },
            { name: 'again', label: 'New password again', type: 'password', autoComplete: 'new-password' },
          ]}
          confirm="Change"
          check={passwordsMatch}
          onSubmit={async (v) => {
            await changePassword(v.current!, v.password!)
            toast('Password changed')
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'reset' && (
        <FormDialog
          title={`Set ${dialog.account.name}'s password`}
          hint={`Every phone and browser signed in as ${dialog.account.name} will need the new one.`}
          fields={[
            { name: 'password', label: 'New password', type: 'password', autoComplete: 'new-password' },
            { name: 'again', label: 'New password again', type: 'password', autoComplete: 'new-password' },
          ]}
          confirm="Set Password"
          check={passwordsMatch}
          onSubmit={async (v) => {
            await setAccountPassword(dialog.account.id, v.password!)
            toast(`${dialog.account.name}'s password is set`)
            await load()
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'new' && (
        <FormDialog
          title="Add account"
          hint="The account gets its own folder in the library, named after it. Photos already in a folder of that name become its photos."
          fields={[
            { name: 'name', label: 'Name', autoComplete: 'off' },
            { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password' },
            { name: 'again', label: 'Password again', type: 'password', autoComplete: 'new-password' },
          ]}
          confirm="Add"
          check={passwordsMatch}
          onSubmit={async (v) => {
            await createAccount(v.name!.trim(), v.password!)
            toast(`Added ${v.name!.trim()}`)
            await load()
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}

/** Where people outside reach the server, which share links are made from. */
function PublicAddress({ current, onSaved }: { current: string | null; onSaved: () => void }) {
  const [value, setValue] = useState(current ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const changed = value.trim() !== (current ?? '')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await saveServerSettings({ publicUrl: value.trim() === '' ? null : value.trim() })
      toast(value.trim() ? 'Links are now made from the public address' : 'Links are now made from the address they are made at')
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section
      title="Sharing"
      footer={
        error ??
        'The address people outside your home reach this server at, through your own domain name, a reverse proxy or a tunnel. Share links are made from it; without one, a link only works where it was made.'
      }
    >
      <form className="settings-form" onSubmit={save}>
        <label className="settings-row">
          <span className="settings-label">Public address</span>
          <input type="url" placeholder="https://photos.example.com" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <div className="settings-actions">
          <button type="submit" className="quiet labelled" disabled={busy || !changed}>
            Save
          </button>
        </div>
      </form>
    </Section>
  )
}
