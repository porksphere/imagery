import type { InviteV1 } from '@imagery/contracts'
import { router, Stack } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { type ReactNode, useEffect, useMemo } from 'react'
import { PlatformColor, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { AccessGate } from '@/components/AccessGate'
import { useAccount } from '@/core/account'
import { AlbumCard, MapCard, PinnedCard } from '@/components/CollectionCard'
import { useMapPoints } from '@/lib/map'
import { type AlbumInfo, useAlbums } from '@/lib/albums'
import { type Scope, scopeKey, useAssets } from '@/lib/library'
import { chosenCover, promptNewAlbum, type ServerAlbum, useServerAlbums, useSharedAlbums } from '@/lib/server-albums'
import { linkCover, refreshLinks, useLinks } from '@/lib/share-links'
import { type Partner, partnerTitle, usePartners } from '@/lib/partners'
import { forgetOwnLinks, type JoinedLink, linkMedia, refreshLink, useJoinedLinks } from '@/lib/joined-links'
import { answerInvite, inviteTitle, refreshInvites, useInvites } from '@/lib/invites'

const SPACING = 10
/** How much of the next card shows past the screen's edge, as in Photos, so a row reads as one that scrolls. */
const PEEK = 12

function open(scope: Scope, title: string) {
  router.push({ pathname: '/album/[id]', params: { id: scopeKey(scope), title } })
}

function Section({ title, side, children }: { title: string; side: number; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={[styles.heading, { paddingHorizontal: side }]}>
        <Text style={styles.headingText}>{title}</Text>
        <SymbolView name="chevron.right" tintColor={PlatformColor('tertiaryLabel')} size={17} style={styles.chevron} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.row, { paddingHorizontal: side }]}>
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
  const chosen = useMemo(() => chosenCover(album), [album])
  return (
    <AlbumCard
      title={album.name}
      subtitle={album.owner?.name}
      cover={chosen ?? assets.at(-1)?.id}
      badge={album.owner || album.people.length > 0 ? 'person.2.fill' : undefined}
      size={size}
      onPress={() => open(scope, album.name)}
    />
  )
}

/** An album or a library someone on another server wants to share: nothing of it shows until it is accepted. */
function InviteTile({ invite, size }: { invite: InviteV1; size: number }) {
  return (
    <AlbumCard
      title={inviteTitle(invite)}
      subtitle={invite.kind === 'library' ? invite.owner.address ?? undefined : `From ${invite.owner.name}`}
      cover={undefined}
      empty="envelope"
      size={size}
      onPress={() => answerInvite(invite, open)}
    />
  )
}

function PartnerTile({ partner, size }: { partner: Partner; size: number }) {
  const scope: Scope = { kind: 'partner', id: partner.libraryId }
  const { assets } = useAssets(scope)
  const title = partnerTitle(partner)
  return <AlbumCard title={title} cover={assets.at(-1)?.id} badge="person.2.fill" size={size} onPress={() => open(scope, title)} />
}

function AlbumTile({ album, size }: { album: AlbumInfo; size: number }) {
  const scope: Scope = { kind: 'album', id: album.id }
  const { assets } = useAssets(scope)
  return (
    <AlbumCard title={album.title} cover={assets.at(-1)?.id} size={size} onPress={() => open(scope, album.title)} />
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
      cover={cover}
      size={size}
      onPress={() => router.push({ pathname: '/shared/[token]', params: { token: link.token } })}
    />
  )
}

function CollectionsBody() {
  const { width } = useWindowDimensions()
  const albums = useAlbums()
  // Imagery's own albums and the server's trash, once there is a server.
  const account = useAccount()
  const own = useServerAlbums()
  const shared = useSharedAlbums()
  const invites = useInvites()
  const libraries = usePartners().theirs
  const places = useMapPoints()
  const joined = useJoinedLinks()
  useEffect(() => {
    if (account) {
      void refreshLinks().then(forgetOwnLinks, () => {})
      void refreshInvites().catch(() => {})
    }
    for (const link of joined) void refreshLink(link.token).catch(() => {})
    // Each link's album is read once as Collections opens, not on every change to the list.
  }, [])
  // Three cards across a phone, as in Photos, and more as the window widens, each about the size
  // Photos' are there; the next card always peeks in past the edge.
  const side = width >= 600 ? 20 : 16
  const across = Math.max(3, Math.floor((width - side * 2 + SPACING) / 128))
  const size = (width - side - SPACING * across - PEEK) / across
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <Section title="Pinned" side={side}>
        <Pinned scope={{ kind: 'favorites' }} title="Favorites" size={size} badge="heart.fill" />
        <Pinned scope={{ kind: 'videos' }} title="Videos" size={size} />
        <Pinned scope={{ kind: 'screenshots' }} title="Screenshots" size={size} />
        {places.ids.length > 0 && (
          <MapCard latitude={places.latitudes[0]!} longitude={places.longitudes[0]!} size={size} onPress={() => router.push('/map')} />
        )}
      </Section>
      {account && own.length > 0 && (
        <Section title="Albums" side={side}>
          {own.map((album) => (
            <ServerAlbumTile key={album.id} album={album} size={size} />
          ))}
        </Section>
      )}
      {((account && (shared.length > 0 || libraries.length > 0 || invites.length > 0)) || joined.length > 0) && (
        <Section title="Shared With You" side={side}>
          {account && invites.map((invite) => <InviteTile key={invite.id} invite={invite} size={size} />)}
          {account &&
            libraries.map((partner) => (
              <PartnerTile key={partner.id} partner={partner} size={size} />
            ))}
          {account &&
            shared.map((album) => (
              <ServerAlbumTile key={album.id} album={album} size={size} />
            ))}
          {joined.map((link) => (
            <JoinedTile key={link.token} link={link} size={size} />
          ))}
        </Section>
      )}
      {/* The iPhone's own albums are Photos'; here they are only looked at. */}
      {albums.length > 0 && (
        <Section title="On This iPhone" side={side}>
          {albums.map((album) => (
            <AlbumTile key={album.id} album={album} size={size} />
          ))}
        </Section>
      )}
      {account && (
        <Section title="Utilities" side={side}>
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
  heading: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: 4 },
  headingText: { fontSize: 22, fontWeight: '700', color: PlatformColor('label') },
  chevron: { width: 17, height: 17 },
  row: { gap: SPACING },
})
