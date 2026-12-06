import type { Person } from '@imagery/contracts'
import { router, Stack } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ReactNode, useEffect, useState } from 'react'
import { ActionSheetIOS, ActivityIndicator, Alert, PlatformColor, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { serverAbout } from '@/core/about'
import { serverClient, setupNeeded, signIn, signOut, useAccount } from '@/core/account'
import { APP_BUILD, APP_VERSION } from '@/core/app-version'
import { askSince, confirmStopSharing, type Partner, setShowInLibrary, shareLibrary, shareLibraryWith, sinceTitle, usePartners } from '@/lib/partners'
import { diagnosticsReport } from '@/lib/diagnostics'
import { checkPlacesNow, usePlacesStatus } from '@/lib/places'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { type BackupStatus, freeUpSpace, retryFailedBackups, setBackupEnabled, startBackup, useBackup } from '@/core/backup'

function Section({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      {title && <Text style={styles.sectionTitle}>{title}</Text>}
      <View style={styles.group}>{children}</View>
      {footer && <Text style={styles.footer}>{footer}</Text>}
    </View>
  )
}

function Row({ label, value, last, children }: { label: string; value?: string; last?: boolean; children?: ReactNode }) {
  return (
    <View style={[styles.row, !last && styles.separated]}>
      <Text style={styles.label}>{label}</Text>
      {value !== undefined && (
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      )}
      {children}
    </View>
  )
}

/** A group's own button darkens under the finger, as a row of Settings does. */
const action = ({ pressed }: { pressed: boolean }) => [styles.action, pressed && styles.pressed]

function backupLine(backup: BackupStatus): string {
  const of = `${backup.backedUp.toLocaleString()} of ${backup.total.toLocaleString()}`
  switch (backup.phase) {
    case 'off':
      return 'Backup is off.'
    case 'signed-out':
      return backup.message ?? 'Sign in to back up.'
    case 'unavailable':
      return backup.message ?? 'Backup isn’t available in this build.'
    case 'preparing':
      return 'Getting ready…'
    case 'uploading':
      if (!backup.enabled) {
        return `Backing up ${backup.requested.toLocaleString()} chosen ${backup.requested === 1 ? 'item' : 'items'}`
      }
      return `Backing up · ${of}`
    case 'paused':
      return backup.message ?? `Paused · ${of} backed up`
    case 'offline':
      return `Waiting for the server · ${of} backed up`
    case 'done': {
      const all = backup.backedUp + backup.failed >= backup.total
      const failed = backup.failed > 0 ? ` · ${backup.failed.toLocaleString()} couldn’t be backed up` : ''
      return all && backup.failed === 0 ? `Backed up · all ${backup.total.toLocaleString()} items` : `${of} backed up${failed}`
    }
  }
}

/** The server this iPhone backs up to, and backup itself: Photos' account sheet, for your own server. */
export default function AccountScreen() {
  const account = useAccount()
  const backup = useBackup()
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The address people on other servers share albums with this account at.
  const [ownAddress, setOwnAddress] = useState<string | null>(null)

  useEffect(() => {
    if (!account) return
    serverClient()
      ?.people()
      .then(({ you }) => setOwnAddress(you?.address ?? null), () => {})
  }, [account])

  // A server with no accounts yet makes its first one from here, so the button says which it is.
  useEffect(() => {
    if (!address.trim()) return setCreating(false)
    let live = true
    const timer = setTimeout(() => {
      setupNeeded(address)
        .then((needed) => live && setCreating(needed))
        .catch(() => live && setCreating(false))
    }, 600)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [address])

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await signIn(address, name, password)
      setPassword('')
      startBackup()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const ready = address.trim() !== '' && name.trim() !== '' && password.length >= 8
  // As last asked, which is each time the app comes to the front.
  const serverVersion = account ? serverAbout()?.version : undefined
  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button onPress={() => router.back()}>Done</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {account ? (
          <>
            <Section title="Server">
              <Row label="Address" value={account.url.replace(/^https?:\/\//, '')} />
              {serverVersion && <Row label="Version" value={serverVersion} />}
              <Row label="Signed in as" value={account.user.name} last={!ownAddress} />
              {ownAddress && (
                <Pressable
                  onPress={() => void Clipboard.setStringAsync(ownAddress).then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))}
                  accessibilityRole="button"
                  accessibilityHint="Copies your address"
                >
                  {({ pressed }) => (
                    <View style={pressed && styles.pressed}>
                      <Row label="Your Address" value={ownAddress} last />
                    </View>
                  )}
                </Pressable>
              )}
            </Section>
            <Section
              title="Backup"
              footer="Photos and videos back up newest first, with their Live Photo videos and edits. iOS carries on with the uploads after you leave Imagery, and wakes it now and then to back up new photos. With it off, the photos you choose still back up: Back Up in a photo’s menu, or in Select."
            >
              <Row label="Back Up This iPhone">
                <Switch value={backup.enabled} onValueChange={setBackupEnabled} />
              </Row>
              <View style={[styles.status, backup.failed > 0 && styles.separated]}>
                {(backup.phase === 'preparing' || backup.phase === 'uploading') && <ActivityIndicator />}
                <Text style={styles.statusText}>{backupLine(backup)}</Text>
              </View>
              {backup.failed > 0 && (
                <Pressable style={action} onPress={retryFailedBackups} accessibilityRole="button">
                  <Text style={styles.tint}>Try Again</Text>
                </Pressable>
              )}
            </Section>
            {backup.freeable > 0 && (
              <Section
                title="Free Up Space"
                footer="Removes photos and videos from this iPhone that are safely on your server. iOS asks first, and keeps them in Recently Deleted for 30 days."
              >
                <Pressable style={action} onPress={() => void freeUpSpace()} accessibilityRole="button">
                  <Text style={styles.tint}>
                    Remove {backup.freeable.toLocaleString()} {backup.freeable === 1 ? 'Item' : 'Items'} From This iPhone
                  </Text>
                </Pressable>
              </Section>
            )}
            <PartnerSharing />
            <OwnPassword />
            <Section>
              <Pressable style={action} onPress={() => void signOut()} accessibilityRole="button">
                <Text style={styles.destructive}>Sign Out</Text>
              </Pressable>
            </Section>
          </>
        ) : (
          <Section
            title="Server"
            footer="Imagery backs up to a server you run. Its address is the one you open it at in a browser, such as 192.168.1.20:4100."
          >
            <TextInput
              style={[styles.input, styles.separated]}
              placeholder="Address"
              placeholderTextColor={PlatformColor('placeholderText')}
              value={address}
              onChangeText={setAddress}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              textContentType="URL"
            />
            <TextInput
              style={[styles.input, styles.separated]}
              placeholder="Name"
              placeholderTextColor={PlatformColor('placeholderText')}
              value={name}
              onChangeText={setName}
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="username"
            />
            <TextInput
              style={styles.input}
              placeholder="Password"
              placeholderTextColor={PlatformColor('placeholderText')}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              textContentType={creating ? 'newPassword' : 'password'}
              onSubmitEditing={() => ready && void submit()}
            />
          </Section>
        )}
        {!account && (
          <>
            {error && <Text style={styles.error}>{error}</Text>}
            <Section>
              <Pressable
                style={action}
                disabled={!ready || busy}
                onPress={() => void submit()}
                accessibilityRole="button"
              >
                {busy ? (
                  <ActivityIndicator />
                ) : (
                  <Text style={[styles.tint, (!ready || busy) && styles.disabled]}>
                    {creating ? 'Create Account' : 'Sign In'}
                  </Text>
                )}
              </Pressable>
            </Section>
          </>
        )}
        <PlaceNames />
        <Section footer="Copies the grid's geometry and where backup stands, to paste into a bug report. It holds no photos, names or addresses.">
          <Row label="Imagery" value={APP_BUILD ? `${APP_VERSION} (${APP_BUILD})` : APP_VERSION} />
          <Pressable style={action} onPress={() => void copyDiagnostics()} accessibilityRole="button">
            <Text style={styles.tint}>Copy Diagnostics</Text>
          </Pressable>
        </Section>
      </ScrollView>
    </>
  )
}

const MIN_PASSWORD = 8

/** The account's own password. A new one signs the account's other devices out; this iPhone stays signed in. */
function OwnPassword() {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const ready = current !== '' && next.length >= MIN_PASSWORD && next === again
  const change = async () => {
    const server = serverClient()
    if (!server) return
    setBusy(true)
    try {
      await server.changePassword(current, next)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setCurrent('')
      setNext('')
      setAgain('')
      setOpen(false)
      setChanged(true)
    } catch (e) {
      Alert.alert('Couldn’t Change Password', e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  if (!open) {
    return (
      <Section footer={changed ? 'Password changed. Your other devices are signed out.' : undefined}>
        <Pressable style={action} onPress={() => setOpen(true)} accessibilityRole="button">
          <Text style={styles.tint}>Change Password</Text>
        </Pressable>
      </Section>
    )
  }
  const footer =
    next !== '' && next.length < MIN_PASSWORD
      ? `A password has at least ${MIN_PASSWORD} characters.`
      : again !== '' && again !== next
        ? 'The two new passwords don’t match.'
        : 'Your other devices are signed out. This iPhone stays signed in.'
  return (
    <Section title="Change Password" footer={footer}>
      <TextInput
        style={[styles.input, styles.separated]}
        placeholder="Current Password"
        placeholderTextColor={PlatformColor('placeholderText')}
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoFocus
        textContentType="password"
      />
      <TextInput
        style={[styles.input, styles.separated]}
        placeholder="New Password"
        placeholderTextColor={PlatformColor('placeholderText')}
        value={next}
        onChangeText={setNext}
        secureTextEntry
        textContentType="newPassword"
      />
      <TextInput
        style={[styles.input, styles.separated]}
        placeholder="New Password Again"
        placeholderTextColor={PlatformColor('placeholderText')}
        value={again}
        onChangeText={setAgain}
        secureTextEntry
        textContentType="newPassword"
        onSubmitEditing={() => ready && !busy && void change()}
      />
      <Pressable style={action} disabled={!ready || busy} onPress={() => void change()} accessibilityRole="button">
        {busy ? <ActivityIndicator /> : <Text style={[styles.tint, !ready && styles.disabled]}>Change Password</Text>}
      </Pressable>
    </Section>
  )
}

/**
 * Partner sharing, as Google Photos offers it: the account's whole library for someone on the
 * server or another, from a day on or all of it, and the libraries others share with it, each in the
 * Library or only in Collections.
 */
function PartnerSharing() {
  const { yours, theirs } = usePartners()
  const [everyone, setEveryone] = useState<Person[] | null>(null)
  const [you, setYou] = useState<Person | null>(null)

  useEffect(() => {
    serverClient()
      ?.people()
      .then(
        ({ people, you }) => {
          setEveryone(people)
          setYou(you ?? null)
        },
        () => setEveryone([]),
      )
  }, [])

  const elsewhere = you?.address != null
  if (everyone === null || (everyone.length === 0 && !elsewhere && yours.length === 0 && theirs.length === 0)) return null
  const others = everyone.filter((p) => !yours.some((y) => y.person.id === p.id))

  const change = (partner: Partner) =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: partner.person.address ?? partner.person.name,
        message: partner.pending ? 'Invited. They see your library once they accept it.' : undefined,
        options: ['Change Which Photos…', partner.pending ? 'Withdraw Invitation' : 'Stop Sharing', 'Cancel'],
        destructiveButtonIndex: 1,
        cancelButtonIndex: 2,
      },
      (index) => {
        if (index === 0) askSince(`Which Photos Does ${partner.person.name} See?`, (since) => void shareLibrary(partner.person, since))
        else if (index === 1) confirmStopSharing(partner)
      },
    )
  const addByAddress = () =>
    Alert.prompt(
      'Someone on Another Server',
      'Type their address, like name@photos.example.com. They see your library once they accept it.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Next',
          onPress: (typed?: string) => {
            const address = typed?.trim() ?? ''
            if (!address) return
            if (!address.includes('@')) return Alert.alert('That Isn’t an Address', 'An address looks like name@photos.example.com.')
            askSince(`Which Photos Does ${address} See?`, (since) => void shareLibraryWith(address, since))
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
    ActionSheetIOS.showActionSheetWithOptions({ title: 'Share Your Library With', options, cancelButtonIndex: options.length - 1 }, (index) => {
      const person = others[index]
      if (person) askSince(`Which Photos Does ${person.name} See?`, (since) => void shareLibrary(person, since))
      else if (elsewhere && index === others.length) addByAddress()
    })
  }
  const canAdd = others.length > 0 || elsewhere

  return (
    <>
      <Section
        title="Partner Sharing"
        footer={
          !canAdd
            ? "There's no one else on this server yet. An admin adds people on the web app's Server page, and sets the server's public address there to share with people on other servers."
            : `Your whole library, for someone on this server or another: they see your photos from the day you choose, never your archive or your trash, and change nothing. They choose whether your photos join their own Library; someone on another server accepts it first.${you?.address ? ` Your address is ${you.address}.` : ''}`
        }
      >
        {yours.map((partner) => (
          <Pressable
            key={partner.id}
            style={({ pressed }) => [styles.row, styles.separated, pressed && styles.pressed]}
            onPress={() => change(partner)}
            accessibilityRole="button"
          >
            <Text style={styles.label} numberOfLines={1}>
              {partner.person.name}
            </Text>
            <Text style={styles.value}>{partner.pending ? 'Invited' : sinceTitle(partner.since)}</Text>
            <SymbolView name="chevron.up.chevron.down" tintColor={PlatformColor('tertiaryLabel')} size={13} style={styles.chevron} />
          </Pressable>
        ))}
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={add}
          disabled={!canAdd}
          accessibilityRole="button"
        >
          <SymbolView name="plus.circle.fill" tintColor={canAdd ? PlatformColor('systemGreen') : PlatformColor('tertiaryLabel')} size={22} style={styles.plus} />
          <Text style={[styles.label, canAdd ? styles.link : styles.off]}>Add Partner…</Text>
        </Pressable>
      </Section>
      {theirs.length > 0 && (
        <Section
          title="Shared With You"
          footer="Show in Library puts their photos in your Library beside your own, and in Search and the map. Either way their library is in Collections, under Shared With You."
        >
          {theirs.map((partner, i) => (
            <Row key={partner.id} label={`${partner.person.name}’s Library`} last={i === theirs.length - 1}>
              <Text style={styles.small}>Show in Library</Text>
              <Switch value={partner.inPhotos} onValueChange={(on) => void setShowInLibrary(partner, on)} />
            </Row>
          ))}
        </Section>
      )}
    </>
  )
}

/** Which list of places photos are named by, and a look for a newer one, which the phone also makes weekly by itself. */
function PlaceNames() {
  const places = usePlacesStatus()
  const [result, setResult] = useState<string | null>(null)
  const when = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  const listed = places.version && /^\d{4}-\d{2}-\d{2}$/.test(places.version) ? when(Date.parse(`${places.version}T00:00:00Z`)) : places.version
  return (
    <Section
      title="Place Names"
      footer={
        places.error ??
        result ??
        'Places are named on this iPhone from a list built monthly from GeoNames, which Imagery downloads by itself. A photo’s location is never sent anywhere to be named.'
      }
    >
      <Row label="GeoNames" value={listed ?? (places.checking ? 'Downloading…' : 'Not downloaded yet')} />
      <Row label="Last checked" value={places.checkedAt ? when(places.checkedAt) : 'Never'} />
      <Pressable
        style={action}
        disabled={places.checking}
        onPress={async () => {
          setResult(null)
          const newer = await checkPlacesNow()
          setResult(newer ? 'Downloaded a newer list.' : 'The list is up to date.')
        }}
        accessibilityRole="button"
      >
        {places.checking ? <ActivityIndicator /> : <Text style={styles.tint}>Check for Update</Text>}
      </Pressable>
    </Section>
  )
}

async function copyDiagnostics() {
  await Clipboard.setStringAsync(await diagnosticsReport())
  Alert.alert('Diagnostics copied', 'Paste them wherever you report the problem.')
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemGroupedBackground') },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  section: { marginTop: 24 },
  sectionTitle: {
    fontSize: 13,
    color: PlatformColor('secondaryLabel'),
    textTransform: 'uppercase',
    marginLeft: 16,
    marginBottom: 6,
  },
  group: {
    borderRadius: 26,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: PlatformColor('secondarySystemGroupedBackground'),
  },
  footer: { fontSize: 13, color: PlatformColor('secondaryLabel'), marginHorizontal: 16, marginTop: 6, lineHeight: 18 },
  row: { minHeight: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  separated: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: PlatformColor('separator') },
  label: { fontSize: 17, color: PlatformColor('label'), flex: 1 },
  value: { fontSize: 17, color: PlatformColor('secondaryLabel'), flexShrink: 1 },
  input: { minHeight: 52, paddingHorizontal: 16, fontSize: 17, color: PlatformColor('label') },
  status: { minHeight: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusText: { fontSize: 15, color: PlatformColor('secondaryLabel'), flex: 1 },
  action: { minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  tint: { fontSize: 17, color: PlatformColor('systemBlue') },
  disabled: { opacity: 0.4 },
  pressed: { backgroundColor: PlatformColor('systemFill') },
  chevron: { width: 13, height: 13 },
  plus: { width: 22, height: 22 },
  link: { color: PlatformColor('link') },
  off: { color: PlatformColor('tertiaryLabel') },
  small: { fontSize: 15, color: PlatformColor('secondaryLabel') },
  destructive: { fontSize: 17, color: PlatformColor('systemRed') },
  error: { color: PlatformColor('systemRed'), fontSize: 15, marginHorizontal: 16, marginTop: 16 },
})
