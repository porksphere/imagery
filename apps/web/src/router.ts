import { useSyncExternalStore } from 'react'

export type Route = { kind: 'photos' } | { kind: 'albums' } | { kind: 'album'; id: string } | { kind: 'archive' } | { kind: 'trash' } | { kind: 'map' }

const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
window.addEventListener('popstate', notify)

/** Goes to a page of the app. The server answers every path with the app, so a reload stays put. */
export function navigate(path: string): void {
  if (path === location.pathname) return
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
    () => location.pathname,
  )
  return routeOf(path)
}

function routeOf(path: string): Route {
  const album = /^\/albums\/([^/]+)\/?$/.exec(path)
  if (album) return { kind: 'album', id: decodeURIComponent(album[1]!) }
  if (/^\/albums\/?$/.test(path)) return { kind: 'albums' }
  if (/^\/archive\/?$/.test(path)) return { kind: 'archive' }
  if (/^\/trash\/?$/.test(path)) return { kind: 'trash' }
  if (/^\/map\/?$/.test(path)) return { kind: 'map' }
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
