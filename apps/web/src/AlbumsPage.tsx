import type { AlbumSummary, InviteV1 } from '@imagery/contracts'
import { Images, Mail, Plus, Users } from 'lucide-react'
import { useState } from 'react'
import { acceptInvite, createAlbum, declineInvite, useAlbums, useInvites, useSharedAlbums } from './albums.ts'
import { thumbnailUrl } from './api.ts'
import { ConfirmDialog, PromptDialog } from './Dialog.tsx'
import { linkTo, navigate } from './router.ts'
import { toast } from './toast.tsx'

const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/** What an invitation offers: an album by its name, or someone's whole library. */
const offered = (invite: InviteV1) => (invite.kind === 'library' ? `${invite.owner.name}’s library` : `“${invite.name}”`)

function AlbumCard({ album }: { album: AlbumSummary }) {
  const sharedBy = album.owner !== undefined
  return (
    <a className="album-card" {...linkTo(`/albums/${album.id}`)}>
      <span className="album-cover">
        {album.coverId ? <img src={thumbnailUrl(album.coverId, String(album.updatedAt))} alt="" loading="lazy" /> : <Images size={36} />}
        {(sharedBy || (album.people ?? 0) > 0) && (
          <span className="album-shared" title={sharedBy ? `Shared by ${album.owner}` : `Shared with ${album.people === 1 ? '1 person' : `${album.people} people`}`}>
            <Users size={14} aria-hidden="true" />
          </span>
        )}
      </span>
      <span className="album-name">{album.name}</span>
      <span className="album-count">{sharedBy ? `${album.owner} · ${items(album.count)}` : items(album.count)}</span>
    </a>
  )
}

/** An album or a whole library someone on another server wants to share, to accept, decline, or decline and block them. */
function Invitation({ invite, onBlock }: { invite: InviteV1; onBlock: () => void }) {
  const [busy, setBusy] = useState(false)
  const answer = async (accept: boolean) => {
    setBusy(true)
    try {
      if (accept) navigate(await acceptInvite(invite.id))
      else {
        await declineInvite(invite.id, false)
        toast(`Declined ${offered(invite)}`)
      }
    } catch (err) {
      toast(`Couldn't answer: ${err instanceof Error ? err.message : String(err)}`)
      setBusy(false)
    }
  }
  return (
    <li>
      <Mail size={20} aria-hidden="true" />
      <span className="invite-text">
        <strong>{invite.kind === 'library' ? offered(invite) : invite.name}</strong>
        <small>
          {invite.owner.name}
          {invite.owner.address && ` (${invite.owner.address})`}
          {invite.kind === 'library'
            ? ' wants to share their library with you. You choose whether it joins your Photos'
            : ` wants to share an album with you${invite.access === 'add' ? ', and lets you add photos' : ''}`}
        </small>
      </span>
      <button className="quiet small" onClick={onBlock} disabled={busy}>
        Block
      </button>
      <button className="quiet" onClick={() => void answer(false)} disabled={busy}>
        Decline
      </button>
      <button className="primary" onClick={() => void answer(true)} disabled={busy}>
        Accept
      </button>
    </li>
  )
}

/**
 * Albums and libraries people on other servers want to share, first, waiting for an answer; then every album as a
 * card, the most recently changed first, and a card that makes a new one; then the albums others
 * share with this one.
 */
export function AlbumsPage({ isAdmin }: { isAdmin: boolean }) {
  const albums = useAlbums()
  const shared = useSharedAlbums()
  const invites = useInvites()
  const [naming, setNaming] = useState(false)
  const [blocking, setBlocking] = useState<InviteV1 | null>(null)
  const [wholeServer, setWholeServer] = useState(false)
  return (
    <main className="albums-page">
      <div className="page-head">
        <h1>Albums</h1>
      </div>
      {invites && invites.length > 0 && (
        <ul className="invites" aria-label="Invitations">
          {invites.map((invite) => (
            <Invitation
              key={invite.id}
              invite={invite}
              onBlock={() => {
                setWholeServer(false)
                setBlocking(invite)
              }}
            />
          ))}
        </ul>
      )}
      <div className="album-cards">
        <button className="album-card new" onClick={() => setNaming(true)}>
          <span className="album-cover">
            <Plus size={36} />
          </span>
          <span className="album-name">New album</span>
        </button>
        {albums?.map((a) => (
          <AlbumCard key={a.id} album={a} />
        ))}
      </div>
      {albums?.length === 0 && <p className="hint centered">Make an album here, or pick photos in Photos and add them to a new one.</p>}
      {shared && shared.length > 0 && (
        <>
          <h2 className="section-head">Shared with you</h2>
          <div className="album-cards">
            {shared.map((a) => (
              <AlbumCard key={a.id} album={a} />
            ))}
          </div>
        </>
      )}
      {blocking && (
        <ConfirmDialog
          title={wholeServer ? `Block ${blocking.server}?` : `Block ${blocking.owner.address ?? blocking.owner.name}?`}
          message={
            wholeServer
              ? `${offered(blocking)} is declined, and nothing anyone on ${blocking.server} shares reaches anyone here. What is shared with people there ends, and what they added leaves it. ${blocking.server} isn’t told.`
              : `${offered(blocking)} is declined, and nothing ${blocking.owner.name} shares with you from now on reaches you.`
          }
          confirm={wholeServer ? 'Decline and Block Server' : 'Decline and Block'}
          onClose={() => setBlocking(null)}
          onConfirm={async () => {
            await declineInvite(blocking.id, true, wholeServer)
            toast(wholeServer ? `Blocked ${blocking.server}` : `Blocked ${blocking.owner.name}`)
          }}
        >
          {isAdmin && blocking.server && (
            <label className="toggle dialog-option">
              <input type="checkbox" checked={wholeServer} onChange={(e) => setWholeServer(e.target.checked)} />
              <span>Block everyone on {blocking.server}</span>
            </label>
          )}
        </ConfirmDialog>
      )}
      {naming && (
        <PromptDialog
          title="New album"
          placeholder="Album name"
          confirm="Create"
          onClose={() => setNaming(false)}
          onSubmit={async (name) => navigate(`/albums/${await createAlbum(name)}`)}
        />
      )}
    </main>
  )
}
