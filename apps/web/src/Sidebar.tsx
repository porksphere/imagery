import { Archive, Heart, Images, Library, Map as MapIcon, Plus, Settings, Share2, Trash2, UsersRound, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createAlbum, refreshAlbums, useAlbums, useInvites, useSharedAlbums } from './albums.ts'
import { PromptDialog } from './Dialog.tsx'
import { refreshPartners, usePartners } from './partners.ts'
import { linkTo, navigate, type Route } from './router.ts'

/**
 * The library's places, beside the grid as Google Photos' web has them: Photos, then Albums and the
 * account's albums under it, with a button for a new one, then what other accounts share with it:
 * their libraries, then their albums. On a narrow window it is a drawer.
 */
export function Sidebar({ route, open, onClose }: { route: Route; open: boolean; onClose: () => void }) {
  const albums = useAlbums()
  const shared = useSharedAlbums()
  const invites = useInvites()?.length ?? 0
  const libraries = usePartners()?.theirs
  const [naming, setNaming] = useState(false)

  useEffect(() => {
    const refresh = () => {
      void refreshAlbums()
      void refreshPartners().catch(() => {})
    }
    refresh()
    const timer = setInterval(refresh, 15_000)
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
          <span className="side-name">Albums</span>
          {invites > 0 && (
            <span className="side-badge" title={invites === 1 ? '1 invitation' : `${invites} invitations`}>
              {invites}
            </span>
          )}
        </a>
        <a {...item('/favorites', route.kind === 'favorites')}>
          <Heart size={20} />
          Favorites
        </a>
        <a {...item('/videos', route.kind === 'videos')}>
          <Video size={20} />
          Videos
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
        {((shared?.length ?? 0) > 0 || (libraries?.length ?? 0) > 0) && (
          <>
            <div className="side-heading">
              <span>Shared with you</span>
            </div>
            {libraries?.map((p) => (
              <a key={p.id} {...item(`/partners/${p.person.id}`, route.kind === 'partner' && route.userId === p.person.id)} title={`${p.person.name}'s library`}>
                <UsersRound size={18} />
                <span className="side-name">{p.person.name}</span>
                <span className="side-count">{p.count.toLocaleString()}</span>
              </a>
            ))}
            {shared?.map((a) => (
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
