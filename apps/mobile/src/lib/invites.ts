import type { InviteV1, Person, PersonAccess } from '@imagery/contracts'
import * as Haptics from 'expo-haptics'
import { useMemo } from 'react'
import { ActionSheetIOS, Alert } from 'react-native'
import { currentAccount, serverClient } from '@/core/account'
import { database } from '@/core/db'
import { saveAlbum, saveInvite } from '@/core/sync'
import { timelineChanged, useTimelineGeneration } from './library'

interface InviteRow {
  id: string
  name: string
  owner: string
  access: PersonAccess
  createdAt: number
  server: string | null
}

function readInvites(): InviteV1[] {
  return database()
    .getAllSync<InviteRow>('SELECT id, name, owner, access, created_at AS createdAt, server FROM invite ORDER BY created_at DESC')
    .map(({ server, ...row }) => ({ ...row, owner: JSON.parse(row.owner) as Person, server: server ?? undefined }))
}

/** Albums people on other servers want to share, the newest first, from the phone's copy of the feed. */
export function useInvites(): InviteV1[] {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return readInvites()
  }, [generation])
}

/** Reads the invitations from the server, for those the feed passed before this build kept them. */
export async function refreshInvites(): Promise<void> {
  const server = serverClient()
  if (!server) return
  const invites = await server.invites()
  const db = database()
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM invite')
    for (const invite of invites) saveInvite(invite)
  })
  timelineChanged()
}

function forget(id: string) {
  database().runSync('DELETE FROM invite WHERE id = ?', id)
  timelineChanged()
}

const who = (owner: Person) => (owner.address ? `${owner.name} (${owner.address})` : owner.name)

/**
 * Asks what to do with an album someone on another server wants to share: Accept, Decline, or
 * Decline and Block, which is confirmed, and for an admin Decline and Block Server, which blocks
 * everyone on the server it came from. `accepted` is given the album once it is this account's.
 */
export function answerInvite(invite: InviteV1, accepted: (albumId: string, name: string) => void): void {
  const server = currentAccount()?.user.isAdmin ? invite.server : undefined
  const options = ['Accept', 'Decline', 'Decline and Block', ...(server ? ['Decline and Block Server'] : []), 'Cancel']
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: `${who(invite.owner)} wants to share “${invite.name}” with you`,
      message: invite.access === 'add' ? 'You can look at its photos, add your own and save theirs to your library.' : 'You can look at its photos and save them to your library.',
      options,
      destructiveButtonIndex: server ? [2, 3] : 2,
      cancelButtonIndex: options.length - 1,
    },
    (index) => {
      if (index === 0) void accept(invite, accepted)
      else if (index === 1) void decline(invite, false)
      else if (index === 2) {
        Alert.alert(`Block ${invite.owner.address ?? invite.owner.name}?`, `Nothing ${invite.owner.name} shares with you from now on reaches you.`, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Decline and Block', style: 'destructive', onPress: () => void decline(invite, true) },
        ])
      } else if (index === 3 && server) {
        Alert.alert(
          `Block ${server}?`,
          `Nothing anyone on ${server} shares reaches anyone on your server. Albums shared with people there end, and what they added leaves them. ${server} isn’t told.`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Decline and Block Server', style: 'destructive', onPress: () => void decline(invite, true, true) },
          ],
        )
      }
    },
  )
}

async function accept(invite: InviteV1, accepted: (albumId: string, name: string) => void) {
  const server = serverClient()
  if (!server) return
  try {
    const album = await server.acceptInvite(invite.id)
    database().withTransactionSync(() => saveAlbum(album))
    forget(invite.id)
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    accepted(album.id, album.name)
  } catch (error) {
    Alert.alert('Couldn’t Accept the Album', error instanceof Error ? error.message : String(error))
  }
}

async function decline(invite: InviteV1, block: boolean, blockServer = false) {
  const server = serverClient()
  if (!server) return
  try {
    await server.declineInvite(invite.id, block, blockServer)
    forget(invite.id)
  } catch (error) {
    Alert.alert('Couldn’t Decline the Album', error instanceof Error ? error.message : String(error))
  }
}
