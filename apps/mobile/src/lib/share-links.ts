import type { LinkAccess, ShareLink } from '@imagery/contracts'
import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { useSyncExternalStore } from 'react'
import { ActionSheetIOS, Alert, Share } from 'react-native'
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
  if (link.hasPassword) parts.push('Password')
  if (link.access === 'add' && link.guests > 0) parts.push(link.guests === 1 ? '1 Person Added' : `${link.guests} People Added`)
  return parts.join(' · ')
}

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

/** What can be done with a link from its row: share it, copy it, turn it off. */
export function linkActions(link: ShareLink): void {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: link.name,
      message: linkSummary(link),
      options: ['Share Link', 'Copy Link', 'Turn Off Link', 'Cancel'],
      destructiveButtonIndex: 2,
      cancelButtonIndex: 3,
    },
    (index) => {
      if (index === 0) void shareLink(link)
      else if (index === 1) void copyLink(link)
      else if (index === 2) confirmTurnOff(link)
    },
  )
}
