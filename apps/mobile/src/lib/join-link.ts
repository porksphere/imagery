import type { JoinPreview } from '@imagery/contracts'
import * as Haptics from 'expo-haptics'
import { router } from 'expo-router'
import { ActionSheetIOS, Alert } from 'react-native'
import { serverClient } from '@/core/account'
import { database } from '@/core/db'
import { type ServerClient, ServerError } from '@/core/server'
import { saveAlbum } from '@/core/sync'

const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`)

/**
 * A link opened while signed in to a server: its album can be joined there, as someone it is shared
 * with, on every device and from any server (docs/SHARING.md → Joining from a link), or looked at as
 * anyone holding the link can. A link the server can't join is simply looked at.
 */
export async function joinOrLook(link: string, look: () => void, cancel: () => void): Promise<void> {
  const server = serverClient()
  const preview = await server?.previewJoin(link).catch(() => null)
  if (!server || !preview) return look()
  if (preview.name === null) askPassword(server, link, preview, look, cancel)
  else offer(server, link, preview, undefined, look, cancel)
}

function askPassword(server: ServerClient, link: string, preview: JoinPreview, look: () => void, cancel: () => void, again = false) {
  Alert.prompt(
    again ? 'That Isn’t the Password' : 'This Album Asks for a Password',
    preview.server ? `It’s shared from ${preview.server}.` : undefined,
    [
      { text: 'Cancel', style: 'cancel', onPress: cancel },
      {
        text: 'Continue',
        isPreferred: true,
        onPress: (password?: string) => {
          if (!password) return cancel()
          server.previewJoin(link, password).then(
            (unlocked) => offer(server, link, unlocked, password, look, cancel),
            (error: unknown) => {
              if (error instanceof ServerError && error.status === 403 && error.message.startsWith('That is not the password')) {
                askPassword(server, link, preview, look, cancel, true)
              } else refused(error, look, cancel)
            },
          )
        },
      },
    ],
    'secure-text',
  )
}

function offer(server: ServerClient, link: string, preview: JoinPreview, password: string | undefined, look: () => void, cancel: () => void) {
  const owner = preview.owner ? `${preview.owner.name}${preview.owner.address ? ` (${preview.owner.address})` : ''}` : 'Someone'
  const from = preview.server ? ` on ${preview.server}` : ''
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: `Join “${preview.name}”?`,
      message: `Shared by ${owner}${from} · ${items(preview.count ?? 0)}. ${
        preview.access === 'add' ? 'You can look at its photos, add your own and save theirs to your library.' : 'You can look at its photos and save them to your library.'
      }`,
      options: ['Join Album', 'Look Without Joining', 'Cancel'],
      cancelButtonIndex: 2,
    },
    (index) => {
      if (index === 0) void join(server, link, password, look, cancel)
      else if (index === 1) look()
      else cancel()
    },
  )
}

async function join(server: ServerClient, link: string, password: string | undefined, look: () => void, cancel: () => void) {
  try {
    const album = await server.joinLink(link, password)
    database().withTransactionSync(() => saveAlbum(album))
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    router.replace({ pathname: '/album/[id]', params: { id: `server-album:${album.id}`, title: album.name } })
  } catch (error) {
    refused(error, look, cancel)
  }
}

function refused(error: unknown, look: () => void, cancel: () => void) {
  Alert.alert('Couldn’t Join the Album', error instanceof Error ? error.message : String(error), [
    { text: 'Look Without Joining', onPress: look },
    { text: 'OK', style: 'cancel', onPress: cancel },
  ])
}
