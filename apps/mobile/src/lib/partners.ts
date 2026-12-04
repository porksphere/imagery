import type { Person } from '@imagery/contracts'
import * as Haptics from 'expo-haptics'
import { useMemo } from 'react'
import { ActionSheetIOS, Alert } from 'react-native'
import { serverClient } from '@/core/account'
import { database } from '@/core/db'
import { savePartner } from '@/core/sync'
import { timelineChanged, useTimelineGeneration } from './library'

/** A library shared whole between this account and someone on the server or another (docs/SHARING.md → Partners). */
export interface Partner {
  id: string
  /** Whose library it is: the account's own, shared with `person`, or `person`'s, shared with the account. */
  library: 'yours' | 'theirs'
  libraryId: string
  person: Person
  /** The first day whose photos are shared, as 2024-01-31; null for all of them. */
  since: string | null
  /** The partner's photos are in the Library, not only on their library's page. */
  inPhotos: boolean
  /** The account's own, with someone on another server who hasn't accepted it yet. */
  pending: boolean
}

interface PartnerRow {
  id: string
  library: 'yours' | 'theirs'
  library_id: string
  person: string
  since: string | null
  in_photos: number
  pending: number
}

const partnerOf = (row: PartnerRow): Partner => ({
  id: row.id,
  library: row.library,
  libraryId: row.library_id,
  person: JSON.parse(row.person) as Person,
  since: row.since,
  inPhotos: row.in_photos === 1,
  pending: row.pending === 1,
})

function readPartners(): { yours: Partner[]; theirs: Partner[] } {
  const all = database().getAllSync<PartnerRow>('SELECT * FROM partner ORDER BY rowid').map(partnerOf)
  return { yours: all.filter((p) => p.library === 'yours'), theirs: all.filter((p) => p.library === 'theirs') }
}

export function usePartners(): { yours: Partner[]; theirs: Partner[] } {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    return readPartners()
  }, [generation])
}

/** A library shared with the account, by its id. */
export function usePartnerLibrary(libraryId: string | null): Partner | null {
  const generation = useTimelineGeneration()
  return useMemo(() => {
    void generation
    if (!libraryId) return null
    const row = database().getFirstSync<PartnerRow>("SELECT * FROM partner WHERE library_id = ? AND library = 'theirs'", libraryId)
    return row ? partnerOf(row) : null
  }, [libraryId, generation])
}

/** The title of a library shared with the account, as Collections and its grid name it. */
export const partnerTitle = (partner: Partner) => `${partner.person.name}’s Library`

const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "3 May 2026" for 2026-05-03. */
export function dayTitle(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  return dayFormat.format(Date.UTC(y!, m! - 1, d!))
}

/** What of a library a partner sees, as a row says it. */
export const sinceTitle = (since: string | null) => (since ? `From ${dayTitle(since)}` : 'All Photos')

const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/**
 * Asks which of the account's photos a partner sees, as action sheets do in Photos: all of them, or
 * from a day on. There is no date picker in this build, so another day is typed.
 */
export function askSince(title: string, chosen: (since: string | null) => void): void {
  const now = new Date()
  const choices: { title: string; since: string | null }[] = [
    { title: 'All Photos', since: null },
    { title: 'From Today On', since: isoDay(now) },
    { title: `From ${now.getFullYear()} On`, since: `${now.getFullYear()}-01-01` },
    { title: 'From a Year Ago', since: isoDay(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate())) },
  ]
  const options = [...choices.map((c) => c.title), 'Another Day…', 'Cancel']
  ActionSheetIOS.showActionSheetWithOptions(
    { title, message: 'They never see your archive or your trash.', options, cancelButtonIndex: options.length - 1 },
    (index) => {
      if (index < choices.length) return chosen(choices[index]!.since)
      if (index !== choices.length) return
      Alert.prompt(
        'Photos From',
        'The first day whose photos they see, as year, month and day.',
        (text) => {
          const day = text.trim()
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day))) chosen(day)
          else Alert.alert('That Isn’t a Day', 'Write it as 2024-01-31.')
        },
        'plain-text',
        `${now.getFullYear()}-01-01`,
        'numbers-and-punctuation',
      )
    },
  )
}

const failed = (title: string, error: unknown) => Alert.alert(title, error instanceof Error ? error.message : String(error))

/** Shares the account's whole library with someone on the server, or changes from which day. */
export async function shareLibrary(person: Person, since: string | null): Promise<boolean> {
  const server = serverClient()
  if (!server) return false
  try {
    savePartner(await server.sharePartner(person.id, since))
    timelineChanged()
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    return true
  } catch (error) {
    failed(`Couldn’t Share with ${person.name}`, error)
    return false
  }
}

/**
 * Shares the account's whole library with an address, here or on another server, where it waits for
 * them to accept, and says so.
 */
export async function shareLibraryWith(address: string, since: string | null): Promise<boolean> {
  const server = serverClient()
  if (!server) return false
  const typed = address.trim().toLowerCase()
  try {
    const partner = await server.sharePartnerAddress(typed, since)
    savePartner(partner)
    timelineChanged()
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    if (partner.pending) Alert.alert(`Invited ${partner.person.name}`, `${partner.person.name} sees your library once they accept it.`)
    return true
  } catch (error) {
    failed(`Couldn’t Share with ${typed}`, error)
    return false
  }
}

export function confirmStopSharing(partner: Partner): void {
  const title = partner.pending ? `Withdraw the Invitation to ${partner.person.name}?` : `Stop Sharing with ${partner.person.name}?`
  const message = partner.pending ? undefined : `Your photos leave ${partner.person.name}’s Imagery. What they saved stays theirs.`
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: partner.pending ? 'Withdraw' : 'Stop Sharing',
      style: 'destructive',
      onPress: async () => {
        const server = serverClient()
        if (!server) return
        try {
          await server.unsharePartner(partner.person.id)
        } catch (error) {
          return failed('Couldn’t Stop Sharing', error)
        }
        database().runSync('DELETE FROM partner WHERE id = ?', partner.id)
        timelineChanged()
      },
    },
  ])
}

/**
 * Puts a partner's photos in the Library beside the account's own, or keeps them on their library's
 * page. The feed sends each again as it is now shown; they move at once here meanwhile.
 */
export async function setShowInLibrary(partner: Partner, inPhotos: boolean): Promise<void> {
  const server = serverClient()
  if (!server) return
  try {
    const next = await server.setPartnerView(partner.person.id, inPhotos)
    const db = database()
    db.withTransactionSync(() => {
      savePartner(next)
      db.runSync('UPDATE remote_asset SET album_only = ? WHERE library_id = ? AND partner = 1', inPhotos ? 0 : 1, partner.libraryId)
    })
    timelineChanged()
  } catch (error) {
    failed('Couldn’t Change It', error)
  }
}

export function confirmStopSeeing(partner: Partner, left?: () => void): void {
  Alert.alert(
    `Stop Seeing ${partnerTitle(partner)}?`,
    `Their photos leave your Library and Collections. Photos you saved stay yours. ${partner.person.name} can share it with you again.`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Stop Seeing',
        style: 'destructive',
        onPress: async () => {
          const server = serverClient()
          if (!server) return
          try {
            await server.leavePartner(partner.person.id)
          } catch (error) {
            return failed('Couldn’t Stop Seeing It', error)
          }
          const db = database()
          db.withTransactionSync(() => {
            db.runSync('DELETE FROM partner WHERE id = ?', partner.id)
            db.runSync('DELETE FROM remote_asset WHERE library_id = ? AND partner = 1', partner.libraryId)
          })
          timelineChanged()
          left?.()
        },
      },
    ],
  )
}
