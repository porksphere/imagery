import { router, Stack } from 'expo-router'
import { type SFSymbol, SymbolView } from 'expo-symbols'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useAccount } from '@/core/account'
import { useAlbums } from '@/lib/albums'
import { fold } from '@/lib/fold'
import { type Scope, scopeKey } from '@/lib/library'
import { type Suggestion, useSuggestions } from '@/lib/search'
import { useServerAlbums } from '@/lib/server-albums'

const MEDIA_TYPES: { title: string; scope: Scope; icon: SFSymbol }[] = [
  { title: 'Favorites', scope: { kind: 'favorites' }, icon: 'heart' },
  { title: 'Videos', scope: { kind: 'videos' }, icon: 'video' },
  { title: 'Screenshots', scope: { kind: 'screenshots' }, icon: 'camera.viewfinder' },
]

function open(scope: Scope, title: string) {
  router.push({ pathname: '/album/[id]', params: { id: scopeKey(scope), title } })
}

function Row({
  icon,
  title,
  subtitle,
  count,
  onPress,
}: {
  icon: SFSymbol
  title: string
  subtitle?: string
  count?: number
  onPress: () => void
}) {
  return (
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={onPress} accessibilityRole="button">
      <SymbolView name={icon} tintColor={PlatformColor('systemBlue')} size={20} style={styles.icon} />
      <View style={styles.rowText}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {count !== undefined && <Text style={styles.count}>{count.toLocaleString()}</Text>}
    </Pressable>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{title}</Text>
      {children}
    </View>
  )
}

function suggestionRows(items: Suggestion[], icon: SFSymbol) {
  return items.map((s) => (
    <Row key={`${s.title}:${s.subtitle ?? ''}`} icon={icon} title={s.title} subtitle={s.subtitle} count={s.count} onPress={() => open({ kind: 'search', q: s.q }, s.title)} />
  ))
}

/**
 * The search tab: before anything is typed, the places with the most photos, the albums and the
 * media types to jump to; as words are typed, how many photos match them, and the places, dates,
 * cameras and albums they could mean, each opening its photos in the Library's grid.
 */
export default function Search() {
  const [text, setText] = useState('')
  const account = useAccount()
  const deviceAlbums = useAlbums()
  const ownAlbums = useServerAlbums()
  const suggestions = useSuggestions(text)
  const query = text.trim()
  const needle = fold(query)
  const albums = [
    ...(account ? ownAlbums.map((a) => ({ title: a.name, scope: { kind: 'serverAlbum', id: a.id } as Scope })) : []),
    ...deviceAlbums.map((a) => ({ title: a.title, scope: { kind: 'album', id: a.id } as Scope })),
  ].filter((a) => needle === '' || fold(a.title).includes(needle))
  const types = MEDIA_TYPES.filter((t) => needle === '' || fold(t.title).includes(needle))

  return (
    <>
      <Stack.Screen
        options={{
          headerSearchBarOptions: {
            placeholder: account ? 'Places, dates, cameras, albums' : 'Dates, albums, media types',
            onChangeText: (e) => setText(e.nativeEvent.text),
            onSearchButtonPress: () => query && open({ kind: 'search', q: query }, query),
          },
        }}
      />
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled">
        {query !== '' && suggestions.photos > 0 && (
          <Section title="Photos">
            <Row
              icon="photo.on.rectangle"
              title={`See All ${suggestions.photos.toLocaleString()} Results`}
              subtitle={`Photos matching “${query}”`}
              onPress={() => open({ kind: 'search', q: query }, query)}
            />
          </Section>
        )}
        {suggestions.places.length > 0 && <Section title="Places">{suggestionRows(suggestions.places, 'mappin.and.ellipse')}</Section>}
        {suggestions.dates.length > 0 && <Section title="Dates">{suggestionRows(suggestions.dates, 'calendar')}</Section>}
        {suggestions.cameras.length > 0 && <Section title="Cameras">{suggestionRows(suggestions.cameras, 'camera')}</Section>}
        {albums.length > 0 && (
          <Section title="Albums">
            {albums.map((a) => (
              <Row key={scopeKey(a.scope)} icon="rectangle.stack" title={a.title} onPress={() => open(a.scope, a.title)} />
            ))}
          </Section>
        )}
        {types.length > 0 && (
          <Section title="Media Types">
            {types.map((t) => (
              <Row key={scopeKey(t.scope)} icon={t.icon} title={t.title} onPress={() => open(t.scope, t.title)} />
            ))}
          </Section>
        )}
        {query !== '' &&
          suggestions.photos === 0 &&
          suggestions.places.length === 0 &&
          suggestions.dates.length === 0 &&
          suggestions.cameras.length === 0 &&
          albums.length === 0 &&
          types.length === 0 && <Text style={styles.note}>No results for “{query}”</Text>}
        {!account && (
          <Text style={styles.note}>
            Sign in to your server to search by place, camera and file name. Photos only on this iPhone are found by when they were
            taken.
          </Text>
        )}
      </ScrollView>
    </>
  )
}

const styles = StyleSheet.create({
  section: { marginTop: 18 },
  heading: { fontSize: 20, fontWeight: '700', color: PlatformColor('label'), paddingHorizontal: 20, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10 },
  pressed: { backgroundColor: PlatformColor('systemFill') },
  icon: { width: 24, height: 24 },
  rowText: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, color: PlatformColor('label') },
  subtitle: { fontSize: 13, color: PlatformColor('secondaryLabel'), marginTop: 1 },
  count: { fontSize: 15, color: PlatformColor('secondaryLabel') },
  note: { padding: 20, fontSize: 13, color: PlatformColor('secondaryLabel') },
})
