import type { LinkAccess, ShareLink } from '@imagery/contracts'
import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { useSyncExternalStore } from 'react'
import { ActionSheetIOS, Alert, Linking, Share } from 'react-native'
import { currentAccount, serverClient } from '@/core/account'
import { database } from '@/core/db'
import { resolve } from './server-albums'

/** What the Share Link sheet is making a link to: one of the server's albums, or photos picked in a grid. */
export type ShareTarget = { kind: 'album'; albumId: string; title: string } | { kind: 'photos'; ids: string[] }

let target: ShareTarget | null = null

/** The sheet reads what it shares from here: thousands of picked ids don't belong in a route's params. */
export function shareTarget(): ShareTarget | null {
  return target
}

/** Opens the Share Link sheet for an album, or for photos picked in a grid. */
export function startShareLink(next: ShareTarget): void {
  if (next.kind === 'photos' && resolve(next.ids).server.length === 0) {
    Alert.alert('Back Up First', 'A link shows photos from your server, and none of these are backed up yet.')
    return
  }
  target = next
  router.push('/share-link')
}

/** A link's address: at the server's public address where its admin set one, else at the address this iPhone uses. */
export function linkUrl(link: ShareLink): string {
  return link.url ?? `${currentAccount()?.url ?? ''}/s/${link.token}`
}

/** A link made at a home address reaches only people on the same network. */
export function homeOnly(link: ShareLink): boolean {
  if (link.url) return false
  const host = (currentAccount()?.url ?? '').replace(/^https?:\/\//, '').split(/[/:]/)[0] ?? ''
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || !host.includes('.') || /\.(local|lan|home\.arpa)$/.test(host)
}

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function linkSummary(link: ShareLink): string {
  const parts = [link.access === 'add' ? 'Can Add Photos' : 'Can View']
  if (link.expiresAt !== null) parts.push(link.expiresAt <= Date.now() ? 'Expired' : `Ends ${dateFormat.format(link.expiresAt)}`)
  if (!link.allowDownload) parts.push('No Downloads')
  if (link.showLocation) parts.push('Shows Places')
  if (link.access === 'add' && link.guests > 0) parts.push(link.guests === 1 ? '1 Person Added' : `${link.guests} People Added`)
  return parts.join(' · ')
}

export const endDate = (at: number) => dateFormat.format(at)

/** The cover as a grid id, from the server's photo this iPhone already knows. */
export function linkCover(link: ShareLink): string | undefined {
  if (!link.coverId) return undefined
  const row = database().getFirstSync<{ updated_at: number }>('SELECT updated_at FROM remote_asset WHERE id = ?', link.coverId)
  return `imagery://${link.coverId}?v=${row?.updated_at ?? 0}`
}

let links: ShareLink[] | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
const announce = () => listeners.forEach((listener) => listener())

/** Reads the account's links from the server again. */
export function refreshLinks(): Promise<void> {
  const client = serverClient()
  if (!client) return Promise.resolve()
  loading ??= client
    .links()
    .then((list) => {
      links = list
      announce()
    })
    .finally(() => {
      loading = null
    })
  return loading
}

/** The account's links, the newest first; null until first read. */
export function useLinks(): ShareLink[] | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => links,
  )
}

export interface LinkChoices {
  access: LinkAccess
  allowDownload: boolean
  showLocation: boolean
  /** Days from now, or null for never. */
  endsInDays: number | null
  password: string | null
}

/** A link the account has, as last read. */
export function linkById(id: string): ShareLink | null {
  return links?.find((l) => l.id === id) ?? null
}

/** The account's own link with this secret, read fresh: a link someone opens may be one they made. */
export async function ownLinkByToken(token: string): Promise<ShareLink | null> {
  if (!serverClient()) return null
  await refreshLinks().catch(() => {})
  return links?.find((l) => l.token === token) ?? null
}

/** Opens what one of the account's own links shares: its album, or for a few photos, Shared Links. */
export function openOwnLink(link: ShareLink, how: 'push' | 'replace' = 'push'): void {
  const go = how === 'replace' ? router.replace : router.push
  if (link.selection) go('/links')
  else go({ pathname: '/album/[id]', params: { id: `server-album:${link.albumId}`, title: link.name } })
}

/** The secrets of the account's links as last read, for telling its own from others'. */
export function ownTokens(): Set<string> {
  return new Set((links ?? []).map((l) => l.token))
}

function replaceLink(link: ShareLink) {
  links = links?.map((l) => (l.id === link.id ? link : l)) ?? [link]
  announce()
}

/**
 * Changes what a link allows, as the web's Sharing page does: `endsInDays` undefined keeps its end
 * where it was set; a password of '' keeps the one it has, null takes it away.
 */
export async function saveLink(link: ShareLink, choices: Omit<LinkChoices, 'endsInDays'> & { endsInDays: number | null | undefined }): Promise<void> {
  const client = serverClient()
  if (!client) throw new Error('Sign in to your server to change a link.')
  replaceLink(
    await client.updateLink(link.id, {
      access: choices.access,
      allowDownload: choices.allowDownload,
      showLocation: choices.showLocation,
      ...(choices.endsInDays !== undefined && { expiresAt: choices.endsInDays === null ? null : Date.now() + choices.endsInDays * 86_400_000 }),
      ...(choices.password === null ? { password: null } : choices.password ? { password: choices.password } : {}),
    }),
  )
}

/** Reads one album's links into the list, for its Share Link sheet to show as the web's dialog does. */
export async function loadAlbumLinks(albumId: string): Promise<void> {
  const fresh = (await serverClient()?.links(albumId)) ?? []
  const others = (links ?? []).filter((l) => l.albumId !== albumId)
  links = [...fresh, ...others].sort((a, b) => b.createdAt - a.createdAt)
  announce()
}

export function editLink(link: ShareLink): void {
  router.push({ pathname: '/share-link', params: { link: link.id } })
}

/** A few photos' link becomes one of the account's albums once it has a name; the link goes on working. */
export function makeAlbum(link: ShareLink): void {
  Alert.prompt('Make an Album', 'The photos become an album in Collections, and the link still works.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Make Album',
      onPress: async (name?: string) => {
        if (!name?.trim()) return
        try {
          replaceLink((await serverClient()!.updateLink(link.id, { albumName: name.trim() })))
        } catch (error) {
          Alert.alert("Couldn't Make the Album", error instanceof Error ? error.message : String(error))
        }
      },
    },
  ])
}

/** Makes the link the sheet was opened for. Photos only on this iPhone aren't in it, and the answer says how many. */
export async function createLink(choices: LinkChoices): Promise<{ link: ShareLink; leftOut: number }> {
  const client = serverClient()
  if (!client || !target) throw new Error('Sign in to your server to share by link.')
  const picked = target.kind === 'photos' ? resolve(target.ids) : null
  const link = await client.createLink({
    ...(target.kind === 'album' ? { albumId: target.albumId } : { assetIds: picked!.server }),
    access: choices.access,
    allowDownload: choices.allowDownload,
    showLocation: choices.showLocation,
    expiresAt: choices.endsInDays === null ? null : Date.now() + choices.endsInDays * 86_400_000,
    password: choices.password || null,
  })
  links = [link, ...(links ?? [])]
  announce()
  return { link, leftOut: picked?.local.length ?? 0 }
}

/** The system share sheet with the link in it, as Photos offers a shared album's link. */
export async function shareLink(link: ShareLink): Promise<void> {
  await Share.share({ url: linkUrl(link) })
}

export async function copyLink(link: ShareLink): Promise<void> {
  await Clipboard.setStringAsync(linkUrl(link))
}

export function confirmTurnOff(link: ShareLink): void {
  Alert.alert(
    'Turn Off Link?',
    link.selection
      ? 'Anyone with it can no longer open it. The photos stay in your library, and so does anything people added.'
      : `Anyone with it can no longer open ${link.name}. The album stays as it is.`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Turn Off',
        style: 'destructive',
        onPress: async () => {
          try {
            await serverClient()?.revokeLink(link.id)
            links = links?.filter((l) => l.id !== link.id) ?? null
            announce()
          } catch (error) {
            Alert.alert("Couldn't Turn Off the Link", error instanceof Error ? error.message : String(error))
          }
        },
      },
    ],
  )
}

/** What can be done with a link from its row, as on the web's Sharing page: share, copy, open, change, make an album, turn off. */
export function linkActions(link: ShareLink): void {
  const actions: [string, () => void][] = [
    ['Share Link', () => void shareLink(link)],
    ['Copy Link', () => void copyLink(link)],
    ['Open Link Page', () => void Linking.openURL(linkUrl(link))],
    ['Edit Link…', () => editLink(link)],
    ...(link.selection ? ([['Make Album…', () => makeAlbum(link)]] as [string, () => void][]) : []),
    ['Turn Off Link', () => confirmTurnOff(link)],
  ]
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: link.name,
      message: linkSummary(link),
      options: [...actions.map(([title]) => title), 'Cancel'],
      destructiveButtonIndex: actions.length - 1,
      cancelButtonIndex: actions.length,
    },
    (index) => actions[index]?.[1](),
  )
}
