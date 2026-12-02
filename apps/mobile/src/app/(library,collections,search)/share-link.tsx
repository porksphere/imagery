import type { LinkAccess, ShareLink } from '@imagery/contracts'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ReactNode, useEffect, useState } from 'react'
import { ActionSheetIOS, ActivityIndicator, Alert, PlatformColor, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { resolve } from '@/lib/server-albums'
import { createLink, endDate, homeOnly, type LinkChoices, linkActions, linkById, linkSummary, loadAlbumLinks, saveLink, shareLink, shareTarget, useLinks } from '@/lib/share-links'

const ENDS: { title: string; days: number | null }[] = [
  { title: 'Never', days: null },
  { title: 'In a Day', days: 1 },
  { title: 'In a Week', days: 7 },
  { title: 'In 30 Days', days: 30 },
]

function Section({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      {title && <Text style={styles.sectionTitle}>{title}</Text>}
      <View style={styles.group}>{children}</View>
      {footer && <Text style={styles.footer}>{footer}</Text>}
    </View>
  )
}

function Choice({ title, detail, chosen, last, onPress }: { title: string; detail: string; chosen: boolean; last?: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.row, !last && styles.separated, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: chosen }}
    >
      <View style={styles.choiceText}>
        <Text style={styles.label}>{title}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      {chosen && <SymbolView name="checkmark" tintColor={PlatformColor('systemBlue')} size={17} style={styles.check} />}
    </Pressable>
  )
}

function Toggle({ label, value, onChange, last }: { label: string; value: boolean; onChange: (value: boolean) => void; last?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.separated]}>
      <Text style={styles.label}>{label}</Text>
      <Switch value={value} onValueChange={onChange} />
    </View>
  )
}

const DAY = 86_400_000

/** The choices a link has now, for changing it: its end as one of the presets where it is one. */
function choicesOf(link: ShareLink): LinkChoices & { keptEnd: number | null } {
  const days = link.expiresAt === null ? null : Math.max(1, Math.round((link.expiresAt - link.createdAt) / DAY))
  const preset = ENDS.some((e) => e.days === days)
  return {
    access: link.access,
    allowDownload: link.allowDownload,
    showLocation: link.showLocation,
    endsInDays: preset ? days : null,
    password: null,
    keptEnd: preset ? null : link.expiresAt,
  }
}

/**
 * Share Link: what a link to an album, or to photos picked in a grid, lets people do, then the
 * system share sheet with it; or, opened on a link (`?link=`), the same choices for changing it,
 * as the web's Sharing page has them. Anyone with a link opens it in a browser, with no account.
 */
export default function ShareLinkSheet() {
  const params = useLocalSearchParams<{ link?: string }>()
  const [editing] = useState(() => (params.link ? linkById(params.link) : null))
  const [target] = useState(shareTarget)
  const initial = editing ? choicesOf(editing) : null
  const [choices, setChoices] = useState<LinkChoices>(initial ?? { access: 'view', allowDownload: true, showLocation: false, endsInDays: null, password: null })
  // An end the web set that is none of the presets stays as it is until another is chosen.
  const [keptEnd, setKeptEnd] = useState<number | null>(initial?.keptEnd ?? null)
  const [endTouched, setEndTouched] = useState(false)
  const [askPassword, setAskPassword] = useState(editing?.hasPassword ?? false)
  const [busy, setBusy] = useState(false)
  const all = useLinks()
  const set = (patch: Partial<LinkChoices>) => setChoices((c) => ({ ...c, ...patch }))
  const picked = !editing && target?.kind === 'photos' ? resolve(target.ids) : null
  const name = editing ? editing.name : target?.kind === 'album' ? target.title : `${picked?.server.length ?? 0} ${picked?.server.length === 1 ? 'Photo' : 'Photos'}`

  const albumId = !editing && target?.kind === 'album' ? target.albumId : null
  const existing = albumId ? (all ?? []).filter((l) => l.albumId === albumId) : []
  useEffect(() => {
    if (albumId) void loadAlbumLinks(albumId).catch(() => {})
  }, [albumId])

  const access = (value: LinkAccess) => {
    const fresh = value === 'add' && choices.access === 'view' && choices.endsInDays === null && keptEnd === null
    if (fresh) setEndTouched(true)
    set({ access: value, endsInDays: fresh ? 30 : choices.endsInDays })
  }

  const chooseEnd = () =>
    ActionSheetIOS.showActionSheetWithOptions({ title: 'Link Ends', options: [...ENDS.map((e) => e.title), 'Cancel'], cancelButtonIndex: ENDS.length }, (index) => {
      if (index >= ENDS.length) return
      set({ endsInDays: ENDS[index]!.days })
      setKeptEnd(null)
      setEndTouched(true)
    })
  const endTitle = keptEnd !== null ? endDate(keptEnd) : (ENDS.find((e) => e.days === choices.endsInDays)?.title ?? '')

  const save = async () => {
    if (askPassword && !choices.password && !(editing?.hasPassword ?? false)) {
      Alert.alert('Password', 'Type the password the link should ask for, or turn Require Password off.')
      return
    }
    setBusy(true)
    try {
      if (editing) {
        await saveLink(editing, {
          ...choices,
          endsInDays: endTouched ? choices.endsInDays : undefined,
          password: askPassword ? (choices.password ?? '') : null,
        })
        router.back()
        return
      }
      const { link } = await createLink({ ...choices, password: askPassword ? choices.password : null })
      const share = async () => {
        await shareLink(link)
        router.back()
      }
      if (homeOnly(link)) {
        Alert.alert(
          'Works at Home Only',
          "This link works only on your home network. An admin can set the server's public address in the web app's Settings, and links are then made from it.",
          [
            { text: 'Share Anyway', onPress: () => void share() },
            { text: 'Done', style: 'cancel', onPress: () => router.back() },
          ],
        )
      } else await share()
    } catch (error) {
      Alert.alert(editing ? "Couldn't Change the Link" : "Couldn't Make the Link", error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: editing ? 'Edit Link' : 'Share Link' }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button onPress={() => router.back()}>Cancel</Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button disabled={busy || (!editing && !target)} onPress={() => void save()}>
          {editing ? 'Save' : 'Create'}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardDismissMode="on-drag" contentInsetAdjustmentBehavior="automatic">
        <Text style={styles.name} numberOfLines={2}>
          {name}
        </Text>
        {existing.length > 0 && (
          <Section title="Links to This Album">
            {existing.map((link, i) => (
              <Pressable
                key={link.id}
                style={({ pressed }) => [styles.row, i < existing.length - 1 && styles.separated, pressed && styles.pressed]}
                onPress={() => linkActions(link)}
                accessibilityRole="button"
              >
                <SymbolView name={link.hasPassword ? 'lock' : 'link'} tintColor={PlatformColor('secondaryLabel')} size={17} style={styles.check} />
                <Text style={styles.label} numberOfLines={1}>
                  {linkSummary(link)}
                </Text>
              </Pressable>
            ))}
          </Section>
        )}
        <Section
          title={existing.length > 0 ? 'New Link' : 'People With the Link Can'}
          footer={picked && picked.local.length > 0 ? `${picked.local.length} of the photos aren't backed up yet, and won't be in the link.` : undefined}
        >
          <Choice title="View" detail="Look at the photos and play the videos" chosen={choices.access === 'view'} onPress={() => access('view')} />
          <Choice
            title="Add Photos"
            detail="Also add their own, and remove only what they added"
            chosen={choices.access === 'add'}
            onPress={() => access('add')}
            last
          />
        </Section>
        <Section footer={choices.allowDownload && !choices.showLocation ? 'Downloaded originals still carry where they were taken, inside the file.' : undefined}>
          <Toggle label="Allow Downloads" value={choices.allowDownload} onChange={(allowDownload) => set({ allowDownload })} />
          <Toggle label="Show Locations" value={choices.showLocation} onChange={(showLocation) => set({ showLocation })} last />
        </Section>
        <Section>
          <Pressable style={({ pressed }) => [styles.row, styles.separated, pressed && styles.pressed]} onPress={chooseEnd} accessibilityRole="button">
            <Text style={styles.label}>Link Ends</Text>
            <Text style={styles.value}>{endTitle}</Text>
            <SymbolView name="chevron.up.chevron.down" tintColor={PlatformColor('tertiaryLabel')} size={13} style={styles.chevron} />
          </Pressable>
          <Toggle label="Require Password" value={askPassword} onChange={setAskPassword} last={!askPassword} />
          {askPassword && (
            <TextInput
              style={styles.input}
              placeholder={editing?.hasPassword ? 'Leave Empty to Keep the Password' : 'Password'}
              placeholderTextColor={PlatformColor('placeholderText')}
              secureTextEntry
              autoFocus={!editing?.hasPassword}
              textContentType="newPassword"
              value={choices.password ?? ''}
              onChangeText={(password) => set({ password })}
            />
          )}
        </Section>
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
  choiceText: { flex: 1, gap: 2 },
  label: { fontSize: 17, color: PlatformColor('label'), flex: 1 },
  detail: { fontSize: 13, color: PlatformColor('secondaryLabel') },
  value: { fontSize: 17, color: PlatformColor('secondaryLabel') },
  check: { width: 17, height: 17 },
  chevron: { width: 13, height: 13 },
  input: { minHeight: 52, paddingHorizontal: 16, fontSize: 17, color: PlatformColor('label') },
  busy: { marginTop: 24 },
})
