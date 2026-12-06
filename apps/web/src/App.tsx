import type { User } from '@imagery/contracts'
import { Menu, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AlbumPage } from './AlbumPage.tsx'
import { AlbumsPage } from './AlbumsPage.tsx'
import { useAlbums, useSharedAlbums } from './albums.ts'
import { ImportPage } from './ImportPage.tsx'
import { JoinPage } from './JoinPage.tsx'
import { ListPage } from './ListPage.tsx'
import { MapPage } from './MapPage.tsx'
import { SearchPage } from './SearchPage.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { SharePage } from './SharePage.tsx'
import { SharingPage } from './SharingPage.tsx'
import { ApiError, authStatus, logout, me } from './api.ts'
import { usePartners } from './partners.ts'
import { navigate, useRoute } from './router.ts'
import { Sidebar } from './Sidebar.tsx'
import { SignIn } from './SignIn.tsx'
import { StatusPill } from './StatusPill.tsx'
import { Timeline } from './Timeline.tsx'
import { Toasts } from './toast.tsx'
import { DropTarget, UploadButton, UploadTray } from './Uploads.tsx'
import { Wordmark } from './Wordmark.tsx'

/** A partner's library shared with the account, once the sidebar has read who shares with it. */
function PartnerPage({ userId, partners }: { userId: string; partners: ReturnType<typeof usePartners> }) {
  if (!partners) return null
  const partner = partners.theirs.find((p) => p.person.id === userId)
  if (!partner) {
    return (
      <main className="timeline">
        <div className="empty">
          <h2>This library isn't shared with you</h2>
          <p>Whoever shared it may have stopped.</p>
        </div>
      </main>
    )
  }
  return <Timeline partner={partner} />
}

type Gate = { kind: 'loading' } | { kind: 'signed-out'; setupNeeded: boolean } | { kind: 'signed-in'; user: User }

export function App() {
  const [gate, setGate] = useState<Gate>({ kind: 'loading' })
  const route = useRoute()
  const [drawer, setDrawer] = useState(false)
  const albums = useAlbums()
  const shared = useSharedAlbums()
  const partners = usePartners()
  // Photos dropped on an album go into it where this account may add to it.
  const open = route.kind === 'album' ? (albums?.find((a) => a.id === route.id) ?? shared?.find((a) => a.id === route.id && a.access === 'add')) : undefined
  const albumId = open?.id ?? null
  const albumName = open?.name ?? null

  useEffect(() => {
    // A link's page asks nothing of an account: whoever holds the link may not have one.
    if (route.kind === 'share') return
    me()
      .then((user) => setGate({ kind: 'signed-in', user }))
      .catch(async (err: unknown) => {
        if (!(err instanceof ApiError) || err.status !== 401) throw err
        const { setupNeeded } = await authStatus()
        setGate({ kind: 'signed-out', setupNeeded })
      })
  }, [])

  if (route.kind === 'share') return <SharePage token={route.token} />
  if (gate.kind === 'loading') return null
  if (gate.kind === 'signed-out') {
    return <SignIn setupNeeded={gate.setupNeeded} onSignedIn={(user) => setGate({ kind: 'signed-in', user })} />
  }
  return (
    <div className="app">
      <header className="bar">
        <button className="quiet icon menu-button" onClick={() => setDrawer(true)} aria-label="Albums and places">
          <Menu size={22} />
        </button>
        <Wordmark />
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            const q = new FormData(e.currentTarget).get('q')?.toString().trim()
            if (q) navigate(`/search?q=${encodeURIComponent(q)}`)
          }}
        >
          <Search size={18} aria-hidden="true" />
          <input
            key={route.kind === 'search' ? route.q : ''}
            name="q"
            type="search"
            defaultValue={route.kind === 'search' ? route.q : ''}
            placeholder="Search places, cameras, dates, albums"
            aria-label="Search your photos"
          />
        </form>
        <StatusPill isAdmin={gate.user.isAdmin} />
        <span className="spacer" />
        <UploadButton target={{ kind: 'library', albumId }} />
        <span className="who">{gate.user.name}</span>
        <button
          className="quiet"
          onClick={async () => {
            await logout()
            setGate({ kind: 'signed-out', setupNeeded: false })
          }}
        >
          Sign out
        </button>
      </header>
      <div className="body">
        <Sidebar route={route} open={drawer} onClose={() => setDrawer(false)} />
        <div className="content">
          {route.kind === 'photos' && <Timeline />}
          {(route.kind === 'favorites' || route.kind === 'videos') && <Timeline key={route.kind} part={route.kind} />}
          {route.kind === 'albums' && <AlbumsPage isAdmin={gate.user.isAdmin} />}
          {route.kind === 'album' && <AlbumPage id={route.id} userId={gate.user.id} />}
          {(route.kind === 'archive' || route.kind === 'trash') && <ListPage which={route.kind} />}
          {route.kind === 'map' && <MapPage />}
          {route.kind === 'search' && <SearchPage q={route.q} />}
          {route.kind === 'settings' && <SettingsPage user={gate.user} />}
          {route.kind === 'import' && <ImportPage />}
          {route.kind === 'sharing' && <SharingPage />}
          {route.kind === 'partner' && <PartnerPage key={route.userId} userId={route.userId} partners={partners} />}
          {route.kind === 'join' && <JoinPage key={route.link} link={route.link} />}
        </div>
      </div>
      <UploadTray />
      {/* A Takeout dropped on its page is read there, not uploaded as plain photos without what Google knew. */}
      <DropTarget target={route.kind === 'import' ? null : { kind: 'library', albumId }} into={albumName} />
      <Toasts />
    </div>
  )
}
