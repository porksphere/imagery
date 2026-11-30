import { Image } from 'expo-image'
import { Link } from 'expo-router'
import { SymbolView } from 'expo-symbols'
import { memo, useEffect, useRef } from 'react'
import { PixelRatio, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { addToAlbum, copyAsset, deleteAssets, duplicateAsset, setFavorite, shareAsset } from '@/lib/actions'
import type { AlbumInfo } from '@/lib/albums'
import { duration } from '@/lib/format'
import type { GridAsset } from '@/lib/library'
import { noteOrigin, registerTile, type TileView, useTileHidden } from '@/lib/viewer-transition'

/** Seven device pixels: Photos' cells are barely rounded, measured off its grid on a 3x screen. */
const RADIUS = PixelRatio.roundToNearestPixel(7 / PixelRatio.get())

interface Props {
  asset: GridAsset
  column: number
  columns: number
  gap: number
  scopeKey: string
  albums: AlbumInfo[]
  /** The whole picture in its square, not cropped to fill it. */
  aspectRatio: boolean
  selecting: boolean
  selected: boolean
  onToggle: (id: string) => void
}

/** The long-press preview: the whole photo at its own shape, as large as fits above the menu. */
function previewSize(asset: GridAsset, screen: { width: number; height: number }) {
  const maxW = screen.width - 32
  const maxH = screen.height * 0.55
  const ratio = asset.width / asset.height
  return ratio > maxW / maxH ? { width: maxW, height: maxW / ratio } : { width: maxH * ratio, height: maxH }
}

export const GridCell = memo(function GridCell({
  asset,
  column,
  columns,
  gap,
  scopeKey,
  albums,
  aspectRatio,
  selecting,
  selected,
  onToggle,
}: Props) {
  const screen = useWindowDimensions()
  const square = useRef<TileView>(null)
  const hidden = useTileHidden(asset.id)
  // Selecting swaps the pressable, so the tile is registered again for the new one.
  useEffect(() => (square.current ? registerTile(asset.id, square.current) : undefined), [asset.id, selecting])
  // Each cell fills its column's slot and gives up its share of the gaps on either side, so every
  // picture is the same width and every gap the same, between columns and between rows.
  const slot = {
    paddingLeft: (column * gap) / columns,
    paddingRight: ((columns - 1 - column) * gap) / columns,
    paddingBottom: gap,
  }
  // The rounded square is what's pressed and measured, so the viewer's photo flies from the
  // picture's own frame and not from its slot, gaps and all.
  const picture = (
    <>
      <Image
        source={{ uri: asset.id }}
        style={styles.fill}
        contentFit={aspectRatio ? 'contain' : 'cover'}
        recyclingKey={asset.id}
        transition={0}
      />
      {asset.favorite && (
        <SymbolView name="heart.fill" tintColor="white" size={16} style={styles.heart} />
      )}
      {asset.video && <Text style={styles.duration}>{duration(asset.duration)}</Text>}
      {selecting && (
        <SymbolView
          name={selected ? 'checkmark.circle.fill' : 'circle'}
          tintColor="white"
          size={22}
          style={styles.check}
        />
      )}
    </>
  )

  if (selecting) {
    return (
      <View style={slot}>
        <Pressable
          ref={square}
          style={hidden ? styles.squareHidden : styles.square}
          onPress={() => onToggle(asset.id)}
          accessibilityState={{ selected }}
          accessibilityRole="button"
        >
          {picture}
        </Pressable>
      </View>
    )
  }

  const preview = previewSize(asset, screen)
  return (
    <View style={slot}>
      <Link href={{ pathname: '/photo/[id]', params: { id: asset.id, scope: scopeKey } }} push asChild>
        <Link.Trigger>
          <Pressable
            ref={square}
            style={hidden ? styles.squareHidden : styles.square}
            onPressIn={() => noteOrigin(asset.id)}
            accessibilityRole="imagebutton"
            accessibilityLabel={asset.video ? 'Video' : 'Photo'}
          >
            {picture}
          </Pressable>
        </Link.Trigger>
        <Link.Preview style={preview}>
          <Image source={{ uri: asset.id }} style={styles.fill} contentFit="cover" />
        </Link.Preview>
        <Link.Menu>
          <Link.Menu inline elementSize="medium">
            <Link.MenuAction title="Copy" icon="doc.on.doc" onPress={() => copyAsset(asset.id)} />
            <Link.MenuAction title="Duplicate" icon="plus.square.on.square" onPress={() => duplicateAsset(asset.id)} />
          </Link.Menu>
          <Link.Menu inline>
            <Link.MenuAction title="Share" icon="square.and.arrow.up" onPress={() => shareAsset(asset.id)} />
            <Link.MenuAction
              title={asset.favorite ? 'Unfavorite' : 'Favorite'}
              icon={asset.favorite ? 'heart.slash' : 'heart'}
              onPress={() => setFavorite(asset.id, !asset.favorite)}
            />
          </Link.Menu>
          <Link.Menu inline>
            <Link.Menu title="Add To" icon="rectangle.stack.badge.plus">
              {albums.map((album) => (
                <Link.MenuAction key={album.id} title={album.title} onPress={() => addToAlbum(asset.id, album.id)} />
              ))}
            </Link.Menu>
          </Link.Menu>
          <Link.Menu inline>
            <Link.MenuAction title="Delete" icon="trash" destructive onPress={() => deleteAssets([asset.id])} />
          </Link.Menu>
        </Link.Menu>
      </Link>
    </View>
  )
})

const styles = StyleSheet.create({
  // One style object each, never an array: the Link's Slot spreads its child's style as an object,
  // and spread from an array the square lost its shape and drew 0 tall.
  square: { aspectRatio: 1, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden' },
  squareHidden: { aspectRatio: 1, borderRadius: RADIUS, borderCurve: 'continuous', overflow: 'hidden', opacity: 0 },
  fill: { flex: 1 },
  heart: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    width: 16,
    height: 16,
    shadowColor: 'black',
    shadowOpacity: 0.4,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  duration: {
    position: 'absolute',
    right: 6,
    bottom: 4,
    color: 'white',
    fontSize: 12,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 2,
  },
  check: { position: 'absolute', right: 6, bottom: 6, width: 22, height: 22 },
})
