import { useSyncExternalStore } from 'react'

export type Route = { kind: 'photos' } | { kind: 'favorites' } | { kind: 'videos' } | { kind: 'albums' } | { kind: 'album'; id: string } | { kind: 'archive' } | { kind: 'trash' } | { kind: 'map' } | { kind: 'search'; q: string } | { kind: 'settings' } | { kind: 'import' } | { kind: 'sharing' } | { kind: 'share'; token: string } | { kind: 'partner'; userId: string } | { kind: 'join'; link: string }

const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
window.addEventListener('popstate', notify)

/** Goes to a page of the app. The server answers every path with the app, so a reload stays put. */
export function navigate(path: string): void {
  if (path === location.pathname + location.search) return
  history.pushState(null, '', path)
  notify()
  window.scrollTo(0, 0)
}

export function useRoute(): Route {
  const path = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => location.pathname + location.search,
  )
  return routeOf(path)
}

function routeOf(where: string): Route {
  const url = new URL(where, location.origin)
  const path = url.pathname
  if (/^\/search\/?$/.test(path)) return { kind: 'search', q: url.searchParams.get('q') ?? '' }
  const album = /^\/albums\/([^/]+)\/?$/.exec(path)
  if (album) return { kind: 'album', id: decodeURIComponent(album[1]!) }
  if (/^\/albums\/?$/.test(path)) return { kind: 'albums' }
  if (/^\/favorites\/?$/.test(path)) return { kind: 'favorites' }
  if (/^\/videos\/?$/.test(path)) return { kind: 'videos' }
  if (/^\/archive\/?$/.test(path)) return { kind: 'archive' }
  if (/^\/trash\/?$/.test(path)) return { kind: 'trash' }
  if (/^\/map\/?$/.test(path)) return { kind: 'map' }
  if (/^\/settings\/?$/.test(path)) return { kind: 'settings' }
  if (/^\/import\/?$/.test(path)) return { kind: 'import' }
  if (/^\/sharing\/?$/.test(path)) return { kind: 'sharing' }
  const partner = /^\/partners\/([^/]+)\/?$/.exec(path)
  if (partner) return { kind: 'partner', userId: decodeURIComponent(partner[1]!) }
  if (/^\/join\/?$/.test(path)) return { kind: 'join', link: url.searchParams.get('link') ?? '' }
  const share = /^\/s\/([A-Za-z0-9_-]{8,})\/?$/.exec(path)
  if (share) return { kind: 'share', token: share[1]! }
  return { kind: 'photos' }
}

/** Props for an anchor that navigates in place, and still opens in a new tab when asked to. */
export function linkTo(path: string) {
  return {
    href: path,
    onClick: (e: React.MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      navigate(path)
    },
  }
}
