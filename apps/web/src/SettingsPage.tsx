import type { About, Account, Device, FederatedServer, FederationSettings, LibraryStatus, PartnerV1, Person, ServerInfo, User } from '@imagery/contracts'
import { KeyRound, RefreshCw, UserPlus } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import {
  about as fetchAbout,
  accounts as fetchAccounts,
  changePassword,
  checkPlaces,
  confirmMissing,
  createAccount,
  devices as fetchDevices,
  federationSettings,
  libraryStatus,
  people as fetchPeople,
  saveServerSettings,
  scanNow,
  replaceFederationKey,
  blockServer,
  serverInfo,
  setAccountPassword,
  setFederationEnabled,
  unblockServer,
} from './api.ts'
import { ConfirmDialog, FormDialog } from './Dialog.tsx'
import { dayTitle, formatBytes } from './format.ts'
import { refreshPartners, shareLibrary, shareLibraryWith, showInPhotos, stopSeeing, stopSharingLibrary, usePartners } from './partners.ts'
import { linkTo } from './router.ts'
import { copyText } from './ShareDialog.tsx'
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
  const [federation, setFederation] = useState<FederationSettings | null>(null)
  const [people, setPeople] = useState<Account[] | null>(null)
  const [server, setServer] = useState<About | null>(null)
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [placesNote, setPlacesNote] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'own' } | { kind: 'new' } | { kind: 'reset'; account: Account } | null>(null)
  const [address, setAddress] = useState<string | null>(null)

  useEffect(() => {
    void fetchPeople()
      .then(({ you }) => setAddress(you?.address ?? null))
      .catch(() => {})
  }, [info?.publicUrl])

  const load = useCallback(async () => {
    setStatus(await libraryStatus())
    if (!user.isAdmin) return
    setInfo(await serverInfo())
    setFederation(await federationSettings())
    setPeople((await fetchAccounts()).accounts)
    setServer(await fetchAbout())
    setDevices((await fetchDevices()).devices)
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
        {address && (
          <Row label="Address">
            <span title="People on other Imagery servers share albums with you at this address">{address}</span>
            <button
              className="quiet small"
              onClick={() =>
                void copyText(address).then(
                  () => toast('Address copied'),
                  () => toast("Couldn't copy the address"),
                )
              }
            >
              Copy
            </button>
          </Row>
        )}
        <div className="settings-actions">
          <button className="quiet icon labelled" onClick={() => setDialog({ kind: 'own' })}>
            <KeyRound size={18} />
            <span>Change password</span>
          </button>
        </div>
      </Section>

      <PartnerSharing />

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
      {user.isAdmin && info?.publicUrl && federation && <OtherServers settings={federation} onChanged={setFederation} />}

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

      {user.isAdmin && server && (
        <Section
          title="Server"
          footer={devices && devices.length > 0 ? 'The phones and browsers signed in, and the app each last asked with. An older app keeps working, without what was added since.' : undefined}
        >
          <Row label="Imagery">
            {server.version}
            {server.commit && <span className="commit">{server.commit.slice(0, 7)}</span>}
          </Row>
          {devices && devices.length > 0 && (
            <table className="accounts">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Device</th>
                  <th>App</th>
                  <th className="number">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d, i) => (
                  <tr key={i}>
                    <td>{d.account}</td>
                    <td>{d.name ?? 'Unnamed'}</td>
                    <td>{d.app ?? 'Browser'}</td>
                    <td className="number">{ago(d.lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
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

const failed = (what: string) => (err: unknown) => toast(`Couldn't ${what}: ${err instanceof Error ? err.message : String(err)}`)

/**
 * The account's whole library shared with people on this server or another, from a day on or all of
 * it, and the libraries others share with it, each in Photos or only on its own page as the account
 * chooses.
 */
/** Which of your photos a partner sees, changed where it is said: all of them, or those from a day on. */
function PartnerSince({ partner }: { partner: PartnerV1 }) {
  // A day being chosen: nothing is changed until it is one.
  const [day, setDay] = useState<string | null>(null)
  const name = partner.person.name
  const set = (since: string | null) => {
    if (since === partner.since) return setDay(null)
    shareLibrary(partner.person.id, since)
      .then(() => {
        setDay(null)
        toast(since ? `${name} sees your photos from ${dayTitle(since)}` : `${name} sees all your photos`)
      })
      .catch(failed('change it'))
  }
  const dated = day !== null || partner.since !== null
  return (
    <span className="partner-since">
      <select
        value={dated ? 'day' : 'all'}
        onChange={(e) => (e.target.value === 'all' ? set(null) : setDay(partner.since ?? ''))}
        aria-label={`Which of your photos ${name} sees`}
      >
        <option value="all">All photos</option>
        <option value="day">Photos from a day on</option>
      </select>
      {dated && (
        <input
          type="date"
          value={day ?? partner.since ?? ''}
          onChange={(e) => setDay(e.target.value)}
          onBlur={() => (day ? set(day) : setDay(null))}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          aria-label="The first day"
        />
      )}
    </span>
  )
}

function PartnerSharing() {
  const partners = usePartners()
  const [everyone, setEveryone] = useState<Person[] | null>(null)
  const [address, setAddress] = useState<string | null>(null)
  const [adding, setAdding] = useState('')
  const [from, setFrom] = useState<'all' | 'day'>('all')
  const [day, setDay] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void fetchPeople().then(({ people, you }) => {
      setEveryone(people)
      setAddress(you?.address ?? null)
    })
    void refreshPartners().catch(() => {})
  }, [])

  if (!partners || !everyone) return null
  // The only account on a server with no public address has nobody to share with.
  if (everyone.length === 0 && !address && partners.theirs.length === 0 && partners.yours.length === 0) return null
  const others = everyone.filter((p) => !partners.yours.some((y) => y.person.id === p.id))
  const since = from === 'day' ? day : null
  const share = () => {
    const typed = adding.trim()
    if (!typed || (from === 'day' && !day)) return
    const here = others.find((p) => p.name.toLowerCase() === typed.toLowerCase() || p.address === typed.toLowerCase())
    if (!here && !typed.includes('@')) return setError(`Nobody here is called ${typed}. For someone on another server, type their address, like name@photos.example.com.`)
    setError(null)
    const shared = here ? shareLibrary(here.id, since).then(() => ({ name: here.name, pending: false })) : shareLibraryWith(typed, since).then((p) => ({ name: p.person.name, pending: p.pending ?? false }))
    shared
      .then(({ name, pending }) => {
        toast(pending ? `Invited ${name}. They see your library once they accept.` : `${name} sees your library now`)
        setAdding('')
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
  }
  return (
    <>
      <Section
        title="Partner sharing"
        footer={`Your whole library, for someone on this server or another, as a family shares one: they see your photos from the day you choose, never your archive or your trash, and can't change anything. They choose whether your photos join their own.${address ? ` For someone on another Imagery server, type their address; yours is ${address}.` : ''}`}
      >
        {partners.yours.map((p) => (
          <Row key={p.id} label={p.person.name}>
            {p.person.address && <small>{p.person.address}</small>}
            {p.pending && <span className="person-tag">Invited</span>}
            <PartnerSince partner={p} />
            <span className="spacer" />
            <button
              className="quiet small"
              onClick={() =>
                stopSharingLibrary(p.person.id)
                  .then(() => toast(p.pending ? `${p.person.name} is no longer invited` : `${p.person.name} no longer sees your library`))
                  .catch(failed('stop sharing'))
              }
            >
              Stop sharing
            </button>
          </Row>
        ))}
        {(others.length > 0 || address) && (
          <form
            className="settings-form partner-add"
            onSubmit={(e) => {
              e.preventDefault()
              share()
            }}
          >
            <input
              list="partner-people"
              value={adding}
              onChange={(e) => {
                setAdding(e.target.value)
                setError(null)
              }}
              placeholder={!address ? 'Share your library with…' : others.length > 0 ? 'Name or address' : 'Address, like name@photos.example.com'}
              aria-label="Person to share your library with"
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id="partner-people">
              {others.map((p) => (
                <option key={p.id} value={p.name}>
                  {p.address ?? ''}
                </option>
              ))}
            </datalist>
            <select value={from} onChange={(e) => setFrom(e.target.value as 'all' | 'day')} aria-label="Which photos">
              <option value="all">All photos</option>
              <option value="day">Photos from a day on</option>
            </select>
            {from === 'day' && <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="The first day" required />}
            <button type="submit" className="primary" disabled={!adding.trim() || (from === 'day' && !day)}>
              Share
            </button>
          </form>
        )}
        {error && <p className="error partner-error">{error}</p>}
      </Section>
      {partners.theirs.length > 0 && (
        <Section title="Libraries shared with you" footer="A library in your Photos shows beside your own photos, in the map and in search, with its own page in the sidebar either way.">
          {partners.theirs.map((p) => (
            <Row key={p.id} label={p.person.name}>
              {p.person.address && <small>{p.person.address}</small>}
              <a {...linkTo(`/partners/${p.person.id}`)}>{p.count === 1 ? '1 item' : `${p.count.toLocaleString()} items`}</a>
              <span className="spacer" />
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={p.inPhotos}
                  onChange={(e) => void showInPhotos(p.person.id, e.target.checked).catch(failed('change it'))}
                />
                <span>Show in Photos</span>
              </label>
              <button
                className="quiet small"
                onClick={() =>
                  stopSeeing(p.person.id)
                    .then(() => toast(`${p.person.name}'s library is gone from yours`))
                    .catch(failed('stop seeing it'))
                }
              >
                Stop seeing
              </button>
            </Row>
          ))}
        </Section>
      )}
    </>
  )
}

const albumCount = (n: number) => (n === 1 ? '1 album' : `${n} albums`)
const libraryCount = (n: number) => (n === 1 ? '1 library' : `${n} libraries`)

/** What a block would end, for the dialog that asks first. */
function blockMessage(server: FederatedServer | undefined, host: string): string {
  const ends = [
    server?.sharedTo &&
      `${albumCount(server.sharedTo)} shared with people there ${server.sharedTo === 1 ? 'ends' : 'end'}, and what they added leaves ${server.sharedTo === 1 ? 'it' : 'them'}`,
    server?.sharedFrom && `${albumCount(server.sharedFrom)} from there ${server.sharedFrom === 1 ? 'leaves' : 'leave'} everyone here`,
    server?.librariesTo && `${libraryCount(server.librariesTo)} shared with people there ${server.librariesTo === 1 ? 'ends' : 'end'}`,
    server?.librariesFrom && `${libraryCount(server.librariesFrom)} from there ${server.librariesFrom === 1 ? 'leaves' : 'leave'} everyone here`,
  ].filter(Boolean)
  return `${ends.length ? `${ends.join('; ')}. ` : ''}Nothing more from ${host} or anything under it reaches anyone here, and nobody here can share with it. It isn’t told.`
}

/**
 * Sharing with other servers, for an admin: whether it is on at all, the key other servers check
 * this one by, and the servers it shares with, each of which can be blocked.
 */
function OtherServers({ settings, onChanged }: { settings: FederationSettings; onChanged: (settings: FederationSettings) => void }) {
  const [replacing, setReplacing] = useState(false)
  const [blocking, setBlocking] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const turn = async (enabled: boolean) => {
    setBusy(true)
    try {
      onChanged(await setFederationEnabled(enabled))
      toast(enabled ? 'Sharing with other servers is on' : 'Sharing with other servers is off. Nothing is lost; it picks up where it was when it’s on again')
    } catch (err) {
      failed('change it')(err)
    } finally {
      setBusy(false)
    }
  }
  const shared = (server: FederatedServer) =>
    [
      server.sharedTo && `${albumCount(server.sharedTo)} shared there`,
      server.sharedFrom && `${albumCount(server.sharedFrom)} from there`,
      server.librariesTo && `${libraryCount(server.librariesTo)} shared there`,
      server.librariesFrom && `${libraryCount(server.librariesFrom)} from there`,
    ]
      .filter(Boolean)
      .join(' · ')
  const target = blocking?.trim().toLowerCase().replace(/^.*@/, '').replace(/^https?:\/\//, '').replace(/[/:].*$/, '') ?? ''
  return (
    <>
      <Section
        title="Other servers"
        footer="People here can share albums and their libraries with people on other Imagery servers, which check what this one sends against its key; a new key is made every 90 days, and can be made now if it may have been copied. Blocking a server ends what is shared with it either way, and it isn’t told."
      >
        <Row label="Share with other servers">
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => void turn(e.target.checked)} />
            <span>{settings.enabled ? 'On' : 'Off'}</span>
          </label>
        </Row>
        <Row label="Server key">
          <span>{settings.keyCreatedAt === null ? 'None yet' : `Made ${dateFormat.format(settings.keyCreatedAt)}`}</span>
          <span className="spacer" />
          <button className="quiet small" onClick={() => setReplacing(true)}>
            Replace…
          </button>
        </Row>
        {settings.servers.map((server) => (
          <Row key={server.host} label={server.host}>
            {server.blockedAt === null ? (
              <>
                <span>{shared(server)}</span>
                <span className="spacer" />
                <button className="quiet small" onClick={() => setBlocking(server.host)}>
                  Block…
                </button>
              </>
            ) : (
              <>
                <span>Blocked {dateFormat.format(server.blockedAt)}</span>
                <span className="spacer" />
                <button
                  className="quiet small"
                  onClick={() =>
                    unblockServer(server.host)
                      .then((next) => {
                        onChanged(next)
                        toast(`${server.host} can be shared with again`)
                      })
                      .catch(failed('unblock it'))
                  }
                >
                  Unblock
                </button>
              </>
            )}
          </Row>
        ))}
        <form
          className="settings-form partner-add"
          onSubmit={(e) => {
            e.preventDefault()
            setBlocking(typed)
          }}
        >
          <input placeholder="photos.example.com" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="A server to block" />
          <button type="submit" className="quiet" disabled={!typed.trim()}>
            Block…
          </button>
        </form>
      </Section>
      {/* Outside the section, whose heading style would reach the dialog's. */}
      {replacing && (
        <ConfirmDialog
          title="Replace this server’s key?"
          message="Other servers take the new key the next time they hear from this one, and stop taking the old one within the hour. Albums shared with people elsewhere carry on as they are."
          confirm="Replace Key"
          onConfirm={async () => {
            onChanged(await replaceFederationKey())
            toast('This server signs with a new key')
          }}
          onClose={() => setReplacing(false)}
        />
      )}
      {blocking !== null && (
        <ConfirmDialog
          title={`Block ${target}?`}
          message={blockMessage(settings.servers.find((s) => s.host === target), target)}
          confirm="Block Server"
          onConfirm={async () => {
            onChanged(await blockServer(blocking))
            setTyped('')
            toast(`Blocked ${target}`)
          }}
          onClose={() => setBlocking(null)}
        />
      )}
    </>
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
