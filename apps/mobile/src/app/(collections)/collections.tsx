import { router, Stack } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ReactNode, useEffect } from 'react'
import { Alert, PlatformColor, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { AccessGate } from '@/components/AccessGate'
import { useAccount } from '@/core/account'
import { AlbumCard, MapCard, PinnedCard } from '@/components/CollectionCard'
import { useMapPoints } from '@/lib/map'
import { type AlbumInfo, useAlbums } from '@/lib/albums'
import { type Scope, scopeKey, useAssets } from '@/lib/library'
import { promptNewAlbum, type ServerAlbum, useServerAlbums } from '@/lib/server-albums'
import { linkCover, openOwnLink, refreshLinks, useLinks } from '@/lib/share-links'
import { addLink, forgetOwnLinks, type JoinedLink, linkMedia, parseLink, refreshLink, useJoinedLinks } from '@/lib/joined-links'
import * as Clipboard from 'expo-clipboard'

const SIDE = 16
const SPACING = 12

function open(scope: Scope, title: string) {
  router.push({ pathname: '/album/[id]', params: { id: scopeKey(scope), title } })
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={styles.headingText}>{title}</Text>
        <SymbolView name="chevron.right" tintColor={PlatformColor('tertiaryLabel')} size={17} style={styles.chevron} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {children}
      </ScrollView>
    </View>
  )
}

function Pinned({
  scope,
  title,
  size,
  badge,
}: {
  scope: Scope
  title: string
  size: number
  badge?: 'heart.fill' | 'trash.fill' | 'archivebox.fill'
}) {
  const { assets } = useAssets(scope)
  return <PinnedCard title={title} cover={assets.at(-1)?.id} badge={badge} size={size} onPress={() => open(scope, title)} />
}

function ServerAlbumTile({ album, size }: { album: ServerAlbum; size: number }) {
  const scope: Scope = { kind: 'serverAlbum', id: album.id }
  const { assets } = useAssets(scope)
  return <AlbumCard title={album.name} count={assets.length} cover={assets.at(-1)?.id} size={size} onPress={() => open(scope, album.name)} />
}

function AlbumTile({ album, size }: { album: AlbumInfo; size: number }) {
  const scope: Scope = { kind: 'album', id: album.id }
  const { assets } = useAssets(scope)
  return (
    <AlbumCard title={album.title} count={assets.length} cover={assets.at(-1)?.id} size={size} onPress={() => open(scope, album.title)} />
  )
}

function SharedLinksTile({ size }: { size: number }) {
  const links = useLinks()
  useEffect(() => {
    void refreshLinks()
  }, [])
  const newest = links?.[0]
  return <PinnedCard title="Shared Links" cover={newest && linkCover(newest)} badge="link" size={size} onPress={() => router.push('/links')} />
}

function JoinedTile({ link, size }: { link: JoinedLink; size: number }) {
  const [id, query] = (link.cover ?? '').split('?v=')
  const cover = link.cover && link.state === 'open' ? linkMedia(link, id!, 'thumbnail', query) : undefined
  return (
    <AlbumCard
      title={link.name ?? 'Shared Album'}
      count={link.count ?? 0}
      cover={cover}
      size={size}
      onPress={() => router.push({ pathname: '/shared/[token]', params: { token: link.token } })}
    />
  )
}

/** Keeps a link someone sent and opens its album: the clipboard's if it holds one, else one typed in. */
async function openSharedLink() {
  const open = async (text: string) => {
    try {
      const added = await addLink(text)
      if ('own' in added) openOwnLink(added.own)
      else router.push({ pathname: '/shared/[token]', params: { token: added.token } })
    } catch (error) {
      Alert.alert("Couldn't Open the Link", error instanceof Error ? error.message : String(error))
    }
  }
  const copied = (await Clipboard.getStringAsync().catch(() => '')) ?? ''
  const found = parseLink(copied)
  if (found) {
    Alert.alert('Open Shared Album?', `${found.base}/s/${found.token}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open', onPress: () => void open(copied) },
    ])
  } else {
    Alert.prompt('Open Shared Album', 'Paste the link someone sent you.', (text) => void open(text), 'plain-text', '', 'url')
  }
}

function CollectionsBody() {
  const { width } = useWindowDimensions()
  const albums = useAlbums()
  // Imagery's own albums and the server's trash, once there is a server.
  const account = useAccount()
  const own = useServerAlbums()
  const places = useMapPoints()
  const joined = useJoinedLinks()
  useEffect(() => {
    if (account) void refreshLinks().then(forgetOwnLinks, () => {})
    for (const link of joined) void refreshLink(link.token).catch(() => {})
    // Each link's album is read once as Collections opens, not on every change to the list.
  }, [])
  // Three cards across a phone, as in Photos, and more as the window widens.
  const across = Math.max(3, Math.floor((width - SIDE * 2 + SPACING) / 170))
  const size = (width - SIDE * 2 - SPACING * (across - 1)) / across
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <Section title="Pinned">
        <Pinned scope={{ kind: 'favorites' }} title="Favorites" size={size} badge="heart.fill" />
        <Pinned scope={{ kind: 'videos' }} title="Videos" size={size} />
        <Pinned scope={{ kind: 'screenshots' }} title="Screenshots" size={size} />
        {places.ids.length > 0 && (
          <MapCard latitude={places.latitudes[0]!} longitude={places.longitudes[0]!} size={size} onPress={() => router.push('/map')} />
        )}
      </Section>
      {account && own.length > 0 && (
        <Section title="Albums">
          {own.map((album) => (
            <ServerAlbumTile key={album.id} album={album} size={size} />
          ))}
        </Section>
      )}
      {joined.length > 0 && (
        <Section title="Shared With You">
          {joined.map((link) => (
            <JoinedTile key={link.token} link={link} size={size} />
          ))}
        </Section>
      )}
      {/* The iPhone's own albums are Photos'; here they are only looked at. */}
      {albums.length > 0 && (
        <Section title="On This iPhone">
          {albums.map((album) => (
            <AlbumTile key={album.id} album={album} size={size} />
          ))}
        </Section>
      )}
      {account && (
        <Section title="Utilities">
          <Pinned scope={{ kind: 'archive' }} title="Archive" size={size} badge="archivebox.fill" />
          <Pinned scope={{ kind: 'trash' }} title="Recently Deleted" size={size} badge="trash.fill" />
          <SharedLinksTile size={size} />
        </Section>
      )}
    </ScrollView>
  )
}

export default function Collections() {
  const account = useAccount()
  return (
    <>
      {/* Photos keeps the account at the top of Collections; here it's the server this iPhone backs up to. */}
      <Stack.Toolbar placement="right">
        {account && (
          <Stack.Toolbar.Button
            icon="plus"
            accessibilityLabel="New Album"
            onPress={() => promptNewAlbum([], (id, name) => open({ kind: 'serverAlbum', id }, name))}
          />
        )}
        <Stack.Toolbar.Button icon="link.badge.plus" accessibilityLabel="Open Shared Album" onPress={() => void openSharedLink()} />
        <Stack.Toolbar.Button icon="person.crop.circle" accessibilityLabel="Server and Backup" onPress={() => router.push('/account')} />
      </Stack.Toolbar>
      <AccessGate>
        <CollectionsBody />
      </AccessGate>
    </>
  )
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  section: { marginTop: 18 },
  heading: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SIDE, marginBottom: 10, gap: 4 },
  headingText: { fontSize: 22, fontWeight: '700', color: PlatformColor('label') },
  chevron: { width: 17, height: 17 },
  row: { paddingHorizontal: SIDE, gap: SPACING },
})
