import { Image } from 'expo-image'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { FlatList, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, StyleSheet, View } from 'react-native'
import type { GridAsset } from '@/lib/library'
import { imageSource } from '@/lib/media-source'

/** Photos' filmstrip, measured off its viewer: narrow crops a little apart, the current photo at
 *  its own shape with room either side. */
const HEIGHT = 30
const WIDTH = 20
const GAP = 3
const SLOT = WIDTH + GAP
const MARGIN = 7

function currentWidth(asset: GridAsset): number {
  const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 1
  return Math.min(HEIGHT * 2, Math.max(WIDTH, HEIGHT * aspect))
}

const Thumb = memo(function Thumb({
  asset,
  index,
  current,
  push,
  onPress,
}: {
  asset: GridAsset
  index: number
  current: boolean
  push: number
  onPress: (index: number) => void
}) {
  return (
    <Pressable
      onPress={() => onPress(index)}
      style={[styles.slot, { transform: [{ translateX: push }] }]}
      accessibilityRole="button"
    >
      <Image
        source={imageSource(asset.id)}
        style={[styles.thumb, { width: current ? currentWidth(asset) : WIDTH }]}
        contentFit="cover"
        recyclingKey={asset.id}
      />
    </Pressable>
  )
})

/**
 * The strip of the list's photos along the bottom of the viewer. It follows the photo the viewer
 * shows, and dragging it moves the viewer through the photos it passes, as Photos' does; a tap
 * goes to that photo. Every photo has the same slot, so a strip of thousands scrolls by its index
 * alone, and the current photo's width is drawn over its neighbours, which make way for it.
 */
export function Filmstrip({
  assets,
  index,
  onScrub,
}: {
  assets: GridAsset[]
  index: number
  onScrub: (index: number) => void
}) {
  const list = useRef<FlatList<GridAsset>>(null)
  const [width, setWidth] = useState(0)
  const scrubbing = useRef(false)
  // The photo the strip is centred on, so the viewer catching up with a scrub doesn't move it back.
  const shown = useRef(index)
  // The first photo sits in the middle of the strip, as does the last.
  const pad = Math.max(0, width / 2 - SLOT / 2)

  useEffect(() => {
    if (scrubbing.current || shown.current === index) return
    shown.current = index
    list.current?.scrollToOffset({ offset: index * SLOT, animated: true })
  }, [index])

  const go = useCallback(
    (i: number) => {
      shown.current = i
      onScrub(i)
      list.current?.scrollToOffset({ offset: i * SLOT, animated: true })
    },
    [onScrub],
  )

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!scrubbing.current) return
    const i = Math.min(assets.length - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / SLOT)))
    if (i === shown.current) return
    shown.current = i
    onScrub(i)
  }

  const current = assets[index]
  const push = current ? currentWidth(current) / 2 + MARGIN - WIDTH / 2 - GAP : 0

  return (
    <View style={styles.strip} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <FlatList
          ref={list}
          data={assets}
          horizontal
          keyExtractor={(a) => a.id}
          extraData={index}
          showsHorizontalScrollIndicator={false}
          ListHeaderComponent={<View style={{ width: pad }} />}
          ListFooterComponent={<View style={{ width: pad }} />}
          getItemLayout={(_, i) => ({ length: SLOT, offset: pad + i * SLOT, index: i })}
          // The window of thumbnails starts at the current photo; the strip is placed on it itself,
          // since a list's own initial scroll would put the photo at its edge, not its middle.
          initialScrollIndex={index}
          contentOffset={{ x: index * SLOT, y: 0 }}
          initialNumToRender={Math.ceil(width / SLOT) + 2}
          windowSize={5}
          snapToInterval={SLOT}
          decelerationRate="fast"
          scrollEventThrottle={16}
          onScrollBeginDrag={() => {
            scrubbing.current = true
          }}
          onScrollEndDrag={(e) => {
            if (!e.nativeEvent.velocity?.x) scrubbing.current = false
          }}
          onMomentumScrollEnd={() => {
            scrubbing.current = false
          }}
          onScroll={onScroll}
          renderItem={({ item, index: i }) => (
            <Thumb asset={item} index={i} current={i === index} push={i < index ? -push : i > index ? push : 0} onPress={go} />
          )}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  strip: { height: HEIGHT, overflow: 'hidden' },
  slot: { width: SLOT, height: HEIGHT, alignItems: 'center' },
  thumb: { height: HEIGHT, borderRadius: 2 },
})
