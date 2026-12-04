import type { FederatedServer } from '@imagery/contracts'
import { HttpError } from '../auth.ts'
import type { Db } from '../db.ts'
import type { JobKind } from '../jobs.ts'
import type { Library } from '../library/library.ts'
import { blockedBy, type Federation, hostOf } from './federation.ts'
import { endGrantsTo } from './home.ts'
import { dropSharesFrom, forgetShare } from './member.ts'
import { endPartnerGrantsTo } from './partners.ts'

/** The servers this one shares with or has blocked, by host, as Settings → Other servers lists them. */
export function knownServers(db: Db): FederatedServer[] {
  const servers = new Map<string, FederatedServer>()
  const entry = (host: string) => {
    let found = servers.get(host)
    if (!found) servers.set(host, (found = { host, sharedTo: 0, sharedFrom: 0, librariesTo: 0, librariesFrom: 0, blockedAt: null }))
    return found
  }
  const count = (key: 'sharedTo' | 'sharedFrom' | 'librariesTo' | 'librariesFrom', sql: string) => {
    for (const { server, n } of db.prepare(sql).all() as { server: string; n: number }[]) {
      const host = hostOf(server)
      if (host) entry(host)[key]! += n
    }
  }
  count('sharedTo', 'SELECT p.server, count(DISTINCT g.album_id) AS n FROM remote_grant g JOIN remote_person p ON p.id = g.person_id GROUP BY p.server')
  count('sharedFrom', "SELECT p.server, count(*) AS n FROM remote_share s JOIN remote_person p ON p.id = s.owner_id WHERE s.kind = 'album' GROUP BY p.server")
  count('librariesTo', 'SELECT p.server, count(DISTINCT g.library_id) AS n FROM remote_partner g JOIN remote_person p ON p.id = g.person_id GROUP BY p.server')
  count('librariesFrom', "SELECT p.server, count(*) AS n FROM remote_share s JOIN remote_person p ON p.id = s.owner_id WHERE s.kind = 'library' GROUP BY p.server")
  for (const { host, blocked_at } of db.prepare('SELECT host, blocked_at FROM blocked_server').all() as { host: string; blocked_at: number }[]) {
    entry(host).blockedAt = blocked_at
  }
  return [...servers.values()].sort((a, b) => a.host.localeCompare(b.host))
}

/**
 * Blocks a server and every host under it, and says nothing to it: the albums and libraries shared
 * with people there end, as if each were taken out (what they added leaves with them), the albums,
 * libraries and invitations from there leave the accounts here, and what was waiting to be sent there
 * is not sent. From then on it can't be shared with, and what it asks is answered as if nothing were here.
 */
export function blockServer(fed: Federation, db: Db, folder: Library, dataDir: string, server: string, enqueue: (kind: JobKind, id: string) => void): void {
  const host = hostOf(server)
  if (!host || !host.includes('.')) throw new HttpError(400, 'name a server by its host, like photos.example.com')
  const own = fed.server()
  const ownHost = own && hostOf(own)
  if (ownHost && (ownHost === host || ownHost.endsWith(`.${host}`))) throw new HttpError(400, 'that is this server')
  const dropped = db.transaction(() => {
    db.prepare('INSERT INTO blocked_server (host, blocked_at) VALUES (?, ?) ON CONFLICT (host) DO NOTHING').run(host, Date.now())
    const blocked = (s: string) => blockedBy(db, s) !== null
    endGrantsTo(db, folder, blocked, enqueue)
    endPartnerGrantsTo(db, blocked)
    const shares = dropSharesFrom(db, blocked)
    for (const { id, server: to } of db.prepare('SELECT id, server FROM outbox').all() as { id: number; server: string }[]) {
      if (blocked(to)) db.prepare('DELETE FROM outbox WHERE id = ?').run(id)
    }
    return shares
  })()
  for (const id of dropped) forgetShare(dataDir, id)
}

/** Lets a blocked server in again. What the block ended stays ended. */
export function unblockServer(db: Db, host: string): void {
  if (db.prepare('DELETE FROM blocked_server WHERE host = ?').run(host.toLowerCase()).changes === 0) throw new HttpError(404, `${host} isn’t blocked`)
}
