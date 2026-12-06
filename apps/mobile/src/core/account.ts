import type { User } from '@imagery/contracts'
import Constants from 'expo-constants'
import * as SecureStore from 'expo-secure-store'
import { useSyncExternalStore } from 'react'
import { remoteChanged } from '@/lib/library'
import { ImageryMedia } from '../../modules/imagery-media'
import { saveAbout } from './about'
import { database, eraseDatabase, getValue, setValue } from './db'
import { apart, normalizeUrl, ServerClient, ServerError } from './server'

export interface Account {
  url: string
  user: User
  token: string
}

// The session token is a credential, so it lives in the Keychain; the rest is in the database.
const TOKEN = 'imagery.session'

let account: Account | null = null
let loaded: Promise<Account | null> | null = null
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

/** Calls `listener` whenever the account changes: signed in, signed out, another server. */
export function onAccountChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function loadAccount(): Promise<Account | null> {
  loaded ??= (async () => {
    const url = getValue('server.url')
    const user = getValue('server.user')
    const token = await SecureStore.getItemAsync(TOKEN)
    account = url && user && token ? { url, user: JSON.parse(user) as User, token } : null
    notify()
    return account
  })()
  return loaded
}

/** The signed-in account as last loaded, for code outside React. */
export function currentAccount(): Account | null {
  return account
}

export function serverClient(): ServerClient | null {
  return account ? new ServerClient(account.url, account.token) : null
}

/** Whether the server at an address has an account yet: with none, signing in makes the first. */
export async function setupNeeded(address: string): Promise<boolean> {
  return (await new ServerClient(normalizeUrl(address)).authStatus()).setupNeeded
}

export async function signIn(address: string, name: string, password: string): Promise<Account> {
  const url = normalizeUrl(address)
  const anonymous = new ServerClient(url)
  const about = await anonymous.about()
  const why = apart(about)
  if (why) throw new ServerError(why, 426)
  const { setupNeeded } = await anonymous.authStatus()
  const session = await anonymous.signIn({ name, password, deviceName: Constants.deviceName ?? undefined }, setupNeeded)
  if (getValue('server.url') !== url) forgetServer()
  saveAbout(about)
  await SecureStore.setItemAsync(TOKEN, session.token)
  setValue('server.url', url)
  setValue('server.user', JSON.stringify(session.user))
  account = { url, user: session.user, token: session.token }
  notify()
  remoteChanged()
  return account
}

export async function signOut(): Promise<void> {
  try {
    await serverClient()?.signOut()
  } catch {}
  await SecureStore.deleteItemAsync(TOKEN)
  setValue('server.user', null)
  // The background runner keeps its own copy of the token; it goes too, with its queue.
  ImageryMedia?.forgetBackup?.()
  ImageryMedia?.configureBackup?.(null, null, false, null, false)
  account = null
  notify()
  remoteChanged()
}

/**
 * Starts over on this iPhone: its sign-in goes, and with the database everything it knew of its own
 * library and of the server's. No photo is touched, here or there.
 */
export async function startOver(): Promise<void> {
  ImageryMedia?.forgetBackup?.()
  ImageryMedia?.configureBackup?.(null, null, false, null, false)
  await SecureStore.deleteItemAsync(TOKEN)
  eraseDatabase()
  account = null
  loaded = null
  notify()
}

/** Another server's copy and progress mean nothing to this one; the phone's own hashes still do. */
function forgetServer() {
  ImageryMedia?.forgetBackup?.()
  const db = database()
  db.withTransactionSync(() => {
    db.execSync(`DELETE FROM remote_asset; DELETE FROM remote_checksum;
      DELETE FROM album; DELETE FROM album_asset; DELETE FROM album_pending; DELETE FROM archive_pending;
      UPDATE local_asset SET state = 'pending', error = NULL, attempts = 0;
      DELETE FROM kv WHERE key IN ('feed.cursor', 'feed.unread', 'server.about');`)
  })
}

export function useAccount(): Account | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => account,
  )
}
