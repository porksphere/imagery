import type { AlbumSummary } from '@imagery/contracts'
import { Images, Plus, Users } from 'lucide-react'
import { useState } from 'react'
import { createAlbum, useAlbums, useSharedAlbums } from './albums.ts'
import { thumbnailUrl } from './api.ts'
import { PromptDialog } from './Dialog.tsx'
import { linkTo, navigate } from './router.ts'

const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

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

/**
 * Every album as a card, the most recently changed first, and a card that makes a new one; then the
 * albums other accounts share with this one.
 */
export function AlbumsPage() {
  const albums = useAlbums()
  const shared = useSharedAlbums()
  const [naming, setNaming] = useState(false)
  return (
    <main className="albums-page">
      <div className="page-head">
        <h1>Albums</h1>
      </div>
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
