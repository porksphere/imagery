import { Images, Plus } from 'lucide-react'
import { useState } from 'react'
import { createAlbum, useAlbums } from './albums.ts'
import { thumbnailUrl } from './api.ts'
import { PromptDialog } from './Dialog.tsx'
import { linkTo, navigate } from './router.ts'

/** Every album as a card, the most recently changed first, and a card that makes a new one. */
export function AlbumsPage() {
  const albums = useAlbums()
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
          <a key={a.id} className="album-card" {...linkTo(`/albums/${a.id}`)}>
            <span className="album-cover">
              {a.coverId ? <img src={thumbnailUrl(a.coverId, String(a.updatedAt))} alt="" loading="lazy" /> : <Images size={36} />}
            </span>
            <span className="album-name">{a.name}</span>
            <span className="album-count">{a.count === 1 ? '1 item' : `${a.count.toLocaleString()} items`}</span>
          </a>
        ))}
      </div>
      {albums?.length === 0 && <p className="hint centered">Make an album here, or pick photos in Photos and add them to a new one.</p>}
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
