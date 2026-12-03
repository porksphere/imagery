import type { AlbumMember, Person, PersonAccess } from '@imagery/contracts'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ReactNode, useEffect, useState } from 'react'
import { ActionSheetIOS, ActivityIndicator, Alert, PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { serverClient } from '@/core/account'
import { confirmLeaveAlbum, confirmUnsharePerson, shareAddress, sharePerson, useServerAlbum } from '@/lib/server-albums'

const ACCESS: { value: PersonAccess; title: string }[] = [
  { value: 'view', title: 'Can View' },
  { value: 'add', title: 'Can Add Photos' },
]

const accessTitle = (access: PersonAccess) => ACCESS.find((a) => a.value === access)!.title

function Section({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      {title && <Text style={styles.sectionTitle}>{title}</Text>}
      <View style={styles.group}>{children}</View>
      {footer && <Text style={styles.footer}>{footer}</Text>}
    </View>
  )
}

function PersonRow({ person, value, note, last, onPress }: { person: Person; value?: string; note?: string; last?: boolean; onPress?: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.row, !last && styles.separated, pressed && onPress && styles.pressed]}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
    >
      <SymbolView name="person.crop.circle.fill" tintColor={PlatformColor('systemGray2')} size={32} style={styles.avatar} />
      <View style={styles.person}>
        <Text style={styles.label} numberOfLines={1}>
          {person.name}
        </Text>
        {(person.address || note) && (
          <Text style={styles.detail} numberOfLines={1}>
            {[person.address, note].filter(Boolean).join(' · ')}
          </Text>
        )}
      </View>
      {value && <Text style={styles.value}>{value}</Text>}
      {onPress && <SymbolView name="chevron.up.chevron.down" tintColor={PlatformColor('tertiaryLabel')} size={13} style={styles.chevron} />}
    </Pressable>
  )
}

/**
 * The people an album is shared with, here or on other servers, as Photos' shared album lists its
 * people: for the owner, each with what they may do, and Add Person; for anyone else, whose it is,
 * what they may do, and Leave Album.
 */
export default function AlbumPeopleSheet() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const album = useServerAlbum(id ?? null)
  const [everyone, setEveryone] = useState<Person[] | null>(null)
  const [you, setYou] = useState<Person | null>(null)
  const [busy, setBusy] = useState(false)
  const owner = album !== null && album.access === null

  useEffect(() => {
    if (!owner) return
    serverClient()
      ?.people()
      .then(
        ({ people, you }) => {
          setEveryone(people)
          setYou(you ?? null)
        },
        () => setEveryone([]),
      )
  }, [owner])

  const share = async (person: Person, access: PersonAccess) => {
    if (!album) return
    setBusy(true)
    await sharePerson(album.id, person, access)
    setBusy(false)
  }

  const change = (member: AlbumMember) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: member.name,
        options: [...ACCESS.map((a) => a.title), 'Stop Sharing', 'Cancel'],
        destructiveButtonIndex: ACCESS.length,
        cancelButtonIndex: ACCESS.length + 1,
      },
      (index) => {
        if (!album) return
        if (index < ACCESS.length) {
          if (ACCESS[index]!.value !== member.access) void share(member, ACCESS[index]!.value)
        } else if (index === ACCESS.length) confirmUnsharePerson(album, member)
      },
    )

  const others = (everyone ?? []).filter((p) => !album?.people.some((m) => m.id === p.id))
  const elsewhere = you?.address != null
  const askAccess = (name: string, chosen: (access: PersonAccess) => void) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: `What Can ${name} Do?`,
        message: 'Either way they can look at the photos and save them to their own library.',
        options: [...ACCESS.map((a) => a.title), 'Cancel'],
        cancelButtonIndex: ACCESS.length,
      },
      (choice) => {
        if (choice < ACCESS.length) chosen(ACCESS[choice]!.value)
      },
    )
  const addByAddress = () =>
    Alert.prompt(
      'Someone on Another Server',
      'Type their address, like name@photos.example.com. They see the album once they accept it.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Next',
          onPress: (typed?: string) => {
            const address = typed?.trim() ?? ''
            if (!album || !address) return
            if (!address.includes('@')) {
              Alert.alert('That Isn’t an Address', 'An address looks like name@photos.example.com.')
              return
            }
            askAccess(address, async (access) => {
              setBusy(true)
              await shareAddress(album.id, address, access)
              setBusy(false)
            })
          },
        },
      ],
      'plain-text',
      '',
      'email-address',
    )
  const add = () => {
    if (others.length === 0) return addByAddress()
    const options = [...others.map((p) => p.name), ...(elsewhere ? ['Someone on Another Server…'] : []), 'Cancel']
    ActionSheetIOS.showActionSheetWithOptions({ title: 'Share With', options, cancelButtonIndex: options.length - 1 }, (index) => {
      const person = others[index]
      if (person) askAccess(person.name, (access) => void share(person, access))
      else if (elsewhere && index === others.length) addByAddress()
    })
  }
  const canAdd = others.length > 0 || elsewhere

  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button onPress={() => router.back()}>Done</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <ScrollView style={styles.root} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
        {album && (
          <Text style={styles.name} numberOfLines={2}>
            {album.name}
          </Text>
        )}
        {album && owner && (
          <Section
            title="People"
            footer={
              everyone === null
                ? undefined
                : !canAdd
                  ? "There's no one else on this server yet. An admin adds people on the web app's Server page, and sets the server's public address there to share with people on other servers."
                  : `They find it under Shared With You; someone on another server accepts it first. Can Add Photos also lets them add their own, and take out only those.${you?.address ? ` Your address is ${you.address}.` : ''}`
            }
          >
            {album.people.map((member) => (
              <PersonRow
                key={member.id}
                person={member}
                value={accessTitle(member.access)}
                note={member.pending ? 'Invited' : undefined}
                onPress={() => change(member)}
              />
            ))}
            {everyone === null ? (
              <View style={styles.row}>
                <ActivityIndicator />
              </View>
            ) : (
              <Pressable
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                onPress={add}
                disabled={!canAdd || busy}
                accessibilityRole="button"
              >
                <SymbolView
                  name="plus.circle.fill"
                  tintColor={canAdd ? PlatformColor('systemGreen') : PlatformColor('tertiaryLabel')}
                  size={22}
                  style={styles.plus}
                />
                <Text style={[styles.label, canAdd ? styles.link : styles.off]}>Add Person…</Text>
              </Pressable>
            )}
          </Section>
        )}
        {album && !owner && (
          <>
            <Section title="Shared By">{album.owner && <PersonRow person={album.owner} last />}</Section>
            <Section
              footer={
                album.access === 'add'
                  ? 'You can add your own photos, and take out the ones you added. Photos others added can be saved to your library.'
                  : 'You can look at the photos and save them to your library.'
              }
            >
              <View style={styles.row}>
                <Text style={styles.label}>You</Text>
                <Text style={styles.value}>{album.access === 'add' ? 'Can Add Photos' : 'Can View'}</Text>
              </View>
            </Section>
            <Section>
              <Pressable
                style={({ pressed }) => [styles.row, styles.centered, pressed && styles.pressed]}
                onPress={() => confirmLeaveAlbum(album, () => router.dismiss(2))}
                accessibilityRole="button"
              >
                <Text style={styles.destructive}>Leave Album</Text>
              </Pressable>
            </Section>
          </>
        )}
        {busy && <ActivityIndicator style={styles.busy} />}
      </ScrollView>
    </>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemGroupedBackground') },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  name: { fontSize: 22, fontWeight: '700', color: PlatformColor('label'), marginTop: 12, marginHorizontal: 16 },
  section: { marginTop: 24 },
  sectionTitle: { fontSize: 13, color: PlatformColor('secondaryLabel'), textTransform: 'uppercase', marginLeft: 16, marginBottom: 6 },
  group: { borderRadius: 26, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: PlatformColor('secondarySystemGroupedBackground') },
  footer: { fontSize: 13, color: PlatformColor('secondaryLabel'), marginHorizontal: 16, marginTop: 6, lineHeight: 18 },
  row: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  separated: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PlatformColor('separator') },
  pressed: { backgroundColor: PlatformColor('systemFill') },
  centered: { justifyContent: 'center' },
  avatar: { width: 32, height: 32 },
  plus: { width: 22, height: 22 },
  person: { flex: 1, gap: 2 },
  label: { fontSize: 17, color: PlatformColor('label'), flex: 1 },
  link: { color: PlatformColor('link') },
  off: { color: PlatformColor('tertiaryLabel') },
  detail: { fontSize: 13, color: PlatformColor('secondaryLabel') },
  value: { fontSize: 17, color: PlatformColor('secondaryLabel') },
  chevron: { width: 13, height: 13 },
  destructive: { fontSize: 17, color: PlatformColor('systemRed') },
  busy: { marginTop: 24 },
})
