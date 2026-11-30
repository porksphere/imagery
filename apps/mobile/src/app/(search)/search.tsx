import { useFocusEffect } from 'expo-router'
import { useCallback } from 'react'
import { note } from '@/lib/diagnostics'
import { router, Stack } from 'expo-router'
import { SymbolView, type SFSymbol } from 'expo-symbols'
import { useState } from 'react'
import { PlatformColor, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useAlbums } from '@/lib/albums'
import { type Scope, scopeKey } from '@/lib/library'

interface Destination {
  title: string
  scope: Scope
  icon: SFSymbol
}

const MEDIA_TYPES: Destination[] = [
  { title: 'Favorites', scope: { kind: 'favorites' }, icon: 'heart' },
  { title: 'Videos', scope: { kind: 'videos' }, icon: 'video' },
  { title: 'Screenshots', scope: { kind: 'screenshots' }, icon: 'camera.viewfinder' },
]

function Row({ item }: { item: Destination }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={() => router.push({ pathname: '/album/[id]', params: { id: scopeKey(item.scope), title: item.title } })}
      accessibilityRole="button"
    >
      <SymbolView name={item.icon} tintColor={PlatformColor('systemBlue')} size={20} style={styles.icon} />
      <Text style={styles.rowText}>{item.title}</Text>
    </Pressable>
  )
}

export default function Search() {
  useFocusEffect(
    useCallback(() => {
      note('focus Search tab')
      return () => note('blur Search tab')
    }, []),
  )
  const [text, setText] = useState('')
  const albums = useAlbums()
  const needle = text.trim().toLowerCase()
  const destinations: Destination[] = [
    ...MEDIA_TYPES,
    ...albums.map((a) => ({ title: a.title, scope: { kind: 'album', id: a.id } as const, icon: 'rectangle.stack' as SFSymbol })),
  ].filter((d) => needle === '' || d.title.toLowerCase().includes(needle))

  return (
    <>
      <Stack.Screen
        options={{
          headerSearchBarOptions: {
            placeholder: 'Albums and media types',
            onChangeText: (e) => setText(e.nativeEvent.text),
          },
        }}
      />
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag">
        <View style={styles.group}>
          {destinations.map((d) => (
            <Row key={scopeKey(d.scope)} item={d} />
          ))}
        </View>
        <Text style={styles.note}>
          Search by place, date, people and the words in photos arrives once Imagery is connected to your server.
        </Text>
      </ScrollView>
    </>
  )
}

const styles = StyleSheet.create({
  group: { marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 12 },
  pressed: { backgroundColor: PlatformColor('systemFill') },
  icon: { width: 24, height: 24 },
  rowText: { fontSize: 17, color: PlatformColor('label') },
  note: { padding: 20, fontSize: 13, color: PlatformColor('secondaryLabel') },
})
