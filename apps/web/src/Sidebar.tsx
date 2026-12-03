import { Archive, Images, Library, Map as MapIcon, Plus, Settings, Share2, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createAlbum, refreshAlbums, useAlbums, useSharedAlbums } from './albums.ts'
import { PromptDialog } from './Dialog.tsx'
import { linkTo, navigate, type Route } from './router.ts'

/**
 * The library's places, beside the grid as Google Photos' web has them: Photos, then Albums and the
 * account's albums under it, with a button for a new one. On a narrow window it is a drawer.
 */
export function Sidebar({ route, open, onClose }: { route: Route; open: boolean; onClose: () => void }) {
  const albums = useAlbums()
  const shared = useSharedAlbums()
  const [naming, setNaming] = useState(false)

  useEffect(() => {
    void refreshAlbums()
    const timer = setInterval(() => void refreshAlbums(), 15_000)
    return () => clearInterval(timer)
  }, [])

  const item = (path: string, active: boolean) => ({
    ...linkTo(path),
    className: `side-item${active ? ' active' : ''}`,
    'aria-current': active ? ('page' as const) : undefined,
  })

  return (
    <>
      {open && <div className="scrim" onClick={onClose} />}
      <nav className={`sidebar${open ? ' open' : ''}`} aria-label="Library" onClick={(e) => (e.target as Element).closest('a') && onClose()}>
        <a {...item('/', route.kind === 'photos')}>
          <Images size={20} />
          Photos
        </a>
        <a {...item('/albums', route.kind === 'albums')}>
          <Library size={20} />
          Albums
        </a>
        <a {...item('/sharing', route.kind === 'sharing')}>
          <Share2 size={20} />
          Sharing
        </a>
        <a {...item('/map', route.kind === 'map')}>
          <MapIcon size={20} />
          Map
        </a>
        <a {...item('/archive', route.kind === 'archive')}>
          <Archive size={20} />
          Archive
        </a>
        <a {...item('/trash', route.kind === 'trash')}>
          <Trash2 size={20} />
          Trash
        </a>
        <div className="side-heading">
          <span>Your albums</span>
          <button className="quiet icon small" onClick={() => setNaming(true)} aria-label="New album" title="New album">
            <Plus size={18} />
          </button>
        </div>
        {albums?.length === 0 && <p className="side-empty">No albums yet</p>}
        {albums?.map((a) => (
          <a key={a.id} {...item(`/albums/${a.id}`, route.kind === 'album' && route.id === a.id)}>
            <span className="side-name">{a.name}</span>
            <span className="side-count">{a.count.toLocaleString()}</span>
          </a>
        ))}
        {shared && shared.length > 0 && (
          <>
            <div className="side-heading">
              <span>Shared with you</span>
            </div>
            {shared.map((a) => (
              <a key={a.id} {...item(`/albums/${a.id}`, route.kind === 'album' && route.id === a.id)} title={`Shared by ${a.owner}`}>
                <span className="side-name">{a.name}</span>
                <span className="side-count">{a.count.toLocaleString()}</span>
              </a>
            ))}
          </>
        )}
        <div className="side-foot">
          <a {...item('/settings', route.kind === 'settings')}>
            <Settings size={20} />
            Settings
          </a>
        </div>
      </nav>
      {naming && (
        <PromptDialog
          title="New album"
          placeholder="Album name"
          confirm="Create"
          onClose={() => setNaming(false)}
          onSubmit={async (name) => navigate(`/albums/${await createAlbum(name)}`)}
        />
      )}
    </>
  )
}
