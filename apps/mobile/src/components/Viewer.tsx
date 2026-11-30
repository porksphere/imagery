import { GlassView } from 'expo-glass-effect'
import { Image } from 'expo-image'
import { Asset } from 'expo-media-library'
import { Link, type NativeStackNavigationProp, router, Stack, useNavigation } from 'expo-router'
import { useVideoPlayer, VideoView } from 'expo-video'
import { type ReactElement, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Animated,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native'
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

/** The picture's own frame on the page: as large as fits, centred. */
function fitted(asset: GridAsset, width: number, height: number) {
  const ratio = asset.width / asset.height
  return ratio > width / height ? { width, height: width / ratio } : { width: height * ratio, height }
}

/**
 * The page the grid opened marks its picture as where UIKit's zoom lands, so the tile grows into
 * the photo itself (on the photo's centre square, the part the tile showed) and not into the page.
 */
function ZoomTarget({ on, children }: { on: boolean; children: ReactElement }) {
  return on ? <Link.AppleZoomTarget>{children}</Link.AppleZoomTarget> : children
}

interface PageProps {
  asset: GridAsset
  width: number
  height: number
  zoomTarget: boolean
}

function PhotoPage({ asset, width, height, zoomTarget, onTap }: PageProps & { onTap: () => void }) {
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
      <Pressable onPress={onTap} style={[styles.page, { width, height }]}>
        <ZoomTarget on={zoomTarget}>
          <Image source={{ uri: asset.id }} style={fitted(asset, width, height)} contentFit="contain" />
        </ZoomTarget>
      </Pressable>
    </ScrollView>
  )
}

function VideoPage({ asset, width, height, zoomTarget, active }: PageProps & { active: boolean }) {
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
  if (!uri) {
    return (
      <View style={[styles.page, { width, height }]}>
        <ZoomTarget on={zoomTarget}>
          <Image source={{ uri: asset.id }} style={fitted(asset, width, height)} contentFit="contain" />
        </ZoomTarget>
      </View>
    )
  }
  return <VideoView player={player} style={{ width, height }} contentFit="contain" nativeControls />
}

/**
 * The page is clear and this black fades in and out under it, the way Photos' backdrop does: inside
 * UIKit's zoom an opaque page's black would be uncovered by the growing frame instead.
 */
function Backdrop() {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>()
  const [opacity] = useState(() => new Animated.Value(0))
  const shown = useRef(false)
  useEffect(() => {
    const fade = (to: number) => {
      shown.current = to === 1
      Animated.timing(opacity, { toValue: to, duration: to ? 250 : 200, useNativeDriver: true }).start()
    }
    fade(1)
    const starts = navigation.addListener('transitionStart', (e) => fade(e.data.closing ? 0 : 1))
    // A swipe away that's let go of comes back without a new start on every path.
    const ends = navigation.addListener('transitionEnd', (e) => {
      if (!e.data.closing && !shown.current) fade(1)
    })
    return () => {
      starts()
      ends()
    }
  }, [navigation, opacity])
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop, { opacity }]} />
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
      <Backdrop />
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
        renderItem={({ item, index: i }) => {
          // Only the photo the grid opened, and only while it is on screen: a target swiped away
          // would send the closing zoom off the side of the screen.
          const zoomTarget = i === start && index === start
          return item.video ? (
            <VideoPage asset={item} width={width} height={height} zoomTarget={zoomTarget} active={i === index} />
          ) : (
            <PhotoPage
              asset={item}
              width={width}
              height={height}
              zoomTarget={zoomTarget}
              onTap={() => setChrome((c) => !c)}
            />
          )
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { backgroundColor: 'black' },
  page: { alignItems: 'center', justifyContent: 'center' },
  marker: { position: 'absolute', width: 0, height: 0 },
  capsule: { paddingHorizontal: 18, paddingVertical: 6, borderRadius: 999, alignItems: 'center' },
  day: { color: 'white', fontSize: 15, fontWeight: '600' },
  time: { color: 'white', fontSize: 12 },
})
