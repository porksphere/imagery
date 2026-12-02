import { router, Stack } from 'expo-router'
import { type ReactNode, useEffect, useState } from 'react'
import { ActivityIndicator, Alert, PlatformColor, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { setupNeeded, signIn, signOut, useAccount } from '@/core/account'
import { diagnosticsReport } from '@/lib/diagnostics'
import { checkPlacesNow, usePlacesStatus } from '@/lib/places'
import * as Clipboard from 'expo-clipboard'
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
              <Row label="Signed in as" value={account.user.name} last />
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
                <Pressable style={styles.action} onPress={retryFailedBackups} accessibilityRole="button">
                  <Text style={styles.tint}>Try Again</Text>
                </Pressable>
              )}
            </Section>
            {backup.freeable > 0 && (
              <Section
                title="Free Up Space"
                footer="Removes photos and videos from this iPhone that are safely on your server. iOS asks first, and keeps them in Recently Deleted for 30 days."
              >
                <Pressable style={styles.action} onPress={() => void freeUpSpace()} accessibilityRole="button">
                  <Text style={styles.tint}>
                    Remove {backup.freeable.toLocaleString()} {backup.freeable === 1 ? 'Item' : 'Items'} From This iPhone
                  </Text>
                </Pressable>
              </Section>
            )}
            <Section>
              <Pressable style={styles.action} onPress={() => void signOut()} accessibilityRole="button">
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
                style={styles.action}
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
          <Pressable style={styles.action} onPress={() => void copyDiagnostics()} accessibilityRole="button">
            <Text style={styles.tint}>Copy Diagnostics</Text>
          </Pressable>
        </Section>
      </ScrollView>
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
        style={styles.action}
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
  destructive: { fontSize: 17, color: PlatformColor('systemRed') },
  error: { color: PlatformColor('systemRed'), fontSize: 15, marginHorizontal: 16, marginTop: 16 },
})
