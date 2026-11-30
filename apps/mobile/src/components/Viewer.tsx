import { GlassView } from 'expo-glass-effect'
import { Image } from 'expo-image'
import { Asset } from 'expo-media-library'
import { Link, router, Stack } from 'expo-router'
import { useVideoPlayer, VideoView } from 'expo-video'
import { useEffect, useState } from 'react'
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { deleteAssets, setFavorite, shareAsset } from '@/lib/actions'
import { dayTitle, duration, timeTitle } from '@/lib/format'
import { findAsset, type GridAsset, listFromKey, useAssets } from '@/lib/library'
import { NavBarTitle } from '../../modules/nav-bar-title'

/** Photos' title capsule: the day over the time, on glass. */
function TitleCapsule({ asset }: { asset: GridAsset }) {
  return (
    <GlassView style={styles.capsule} glassEffectStyle="regular">
      <Text style={styles.day}>{dayTitle(asset.created)}</Text>
      <Text style={styles.time}>{timeTitle(asset.created)}</Text>
    </GlassView>
  )
}

function PhotoPage({ asset, width, height, onTap }: { asset: GridAsset; width: number; height: number; onTap: () => void }) {
  return (
    <ScrollView
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      maximumZoomScale={4}
      minimumZoomScale={1}
      bouncesZoom
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      <Pressable onPress={onTap} style={{ width, height }}>
        <Image source={{ uri: asset.id }} style={{ width, height }} contentFit="contain" />
      </Pressable>
    </ScrollView>
  )
}

function VideoPage({ asset, width, height, active }: { asset: GridAsset; width: number; height: number; active: boolean }) {
  // AVPlayer can't read a ph:// URL; the asset's file is asked for once the page is reached.
  const [uri, setUri] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    new Asset(asset.id)
      .getUri()
      .then((u) => live && setUri(u))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [asset.id])
  const player = useVideoPlayer(uri)
  useEffect(() => {
    if (!active) player.pause()
  }, [active, player])
  if (!uri) return <Image source={{ uri: asset.id }} style={{ width, height }} contentFit="contain" />
  return <VideoView player={player} style={{ width, height }} contentFit="contain" nativeControls />
}

export function Viewer({ id, scopeKey }: { id: string; scopeKey: string }) {
  const list = listFromKey(scopeKey)
  const { assets } = useAssets(list.scope, list.filter)
  const { width, height } = useWindowDimensions()
  // The grid opened this page, so the list is already loaded; where it starts is fixed at open.
  const [start] = useState(() => Math.max(0, assets.findIndex((a) => a.id === id)))
  const [index, setIndex] = useState(start)
  const [chrome, setChrome] = useState(true)
  const current = assets[index] ?? findAsset(id)

  if (!current) return null

  const showInfo = () => {
    const lines = [
      `${dayTitle(current.created)}, ${timeTitle(current.created)}`,
      `${current.width} × ${current.height}`,
      current.video ? `Video, ${duration(current.duration)}` : current.live ? 'Live Photo' : 'Photo',
    ]
    Alert.alert('Info', lines.join('\n'))
  }

  const remove = async () => {
    if (!(await deleteAssets([current.id]))) return
    if (assets.length <= 1) router.back()
    else setIndex((i) => Math.min(i, assets.length - 2))
  }

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{
          headerShown: chrome,
          headerTransparent: true,
          headerTitle: () => <TitleCapsule asset={current} />,
        }}
      />
      {chrome && (
        <Stack.Toolbar>
          <Stack.Toolbar.Button icon="square.and.arrow.up" accessibilityLabel="Share" onPress={() => shareAsset(current.id)} />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon={current.favorite ? 'heart.fill' : 'heart'}
            accessibilityLabel={current.favorite ? 'Unfavorite' : 'Favorite'}
            onPress={() => setFavorite(current.id, !current.favorite)}
          />
          <Stack.Toolbar.Button icon="info.circle" accessibilityLabel="Info" onPress={showInfo} />
          <Stack.Toolbar.Button icon="slider.horizontal.3" accessibilityLabel="Edit" disabled />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button icon="trash" accessibilityLabel="Delete" onPress={remove} />
        </Stack.Toolbar>
      )}
      {NavBarTitle && <NavBarTitle dark inline={false} style={styles.marker} />}
      <Link.AppleZoomTarget>
        <FlatList
          data={assets}
          horizontal
          pagingEnabled
          initialScrollIndex={start}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          keyExtractor={(a) => a.id}
          extraData={`${index}:${width}:${height}`}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
          renderItem={({ item, index: i }) =>
            item.video ? (
              <VideoPage asset={item} width={width} height={height} active={i === index} />
            ) : (
              <PhotoPage asset={item} width={width} height={height} onTap={() => setChrome((c) => !c)} />
            )
          }
        />
      </Link.AppleZoomTarget>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'black' },
  marker: { position: 'absolute', width: 0, height: 0 },
  capsule: { paddingHorizontal: 18, paddingVertical: 6, borderRadius: 999, alignItems: 'center' },
  day: { color: 'white', fontSize: 15, fontWeight: '600' },
  time: { color: 'white', fontSize: 12 },
})
