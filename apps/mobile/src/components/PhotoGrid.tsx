import { LegendList } from '@legendapp/list/react-native'
import { Stack } from 'expo-router'
import { useCallback, useMemo, useState } from 'react'
import { PlatformColor, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { deleteAssets, setFavorite, shareAsset } from '@/lib/actions'
import { useAlbums } from '@/lib/albums'
import { type GridAsset, type Scope, scopeKey, useAssets } from '@/lib/library'
import { GridCell } from './GridCell'
import { LimitedAccessNote } from './AccessGate'

export const GAP = 2

function columnsFor(width: number): number {
  if (width >= 1000) return 7
  if (width >= 700) return 5
  return 3
}

/**
 * Square cells edge to edge with a hairline gap, oldest at the top and opening at the newest, as
 * Photos' Library does.
 */
export function PhotoGrid({ scope }: { scope: Scope }) {
  const { assets, done } = useAssets(scope)
  const albums = useAlbums()
  const { width } = useWindowDimensions()
  const columns = columnsFor(width)
  const size = (width - GAP * (columns - 1)) / columns
  const key = scopeKey(scope)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())

  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const endSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }

  const counts = useMemo(() => {
    const videos = assets.filter((a) => a.video).length
    return { photos: assets.length - videos, videos }
  }, [assets])

  const renderItem = useCallback(
    ({ item }: { item: GridAsset }) => (
      <GridCell
        asset={item}
        size={size}
        scopeKey={key}
        albums={albums}
        selecting={selecting}
        selected={selected.has(item.id)}
        onToggle={toggle}
      />
    ),
    [size, key, albums, selecting, selected, toggle],
  )

  const chosen = [...selected]
  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button onPress={() => (selecting ? endSelecting() : setSelecting(true))}>
          {selecting ? 'Done' : 'Select'}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      {selecting && (
        <Stack.Toolbar>
          <Stack.Toolbar.Button
            icon="square.and.arrow.up"
            accessibilityLabel="Share"
            disabled={chosen.length !== 1}
            onPress={() => chosen[0] && shareAsset(chosen[0])}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="heart"
            accessibilityLabel="Favorite"
            disabled={chosen.length === 0}
            onPress={() => {
              for (const id of chosen) void setFavorite(id, true)
              endSelecting()
            }}
          />
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button
            icon="trash"
            accessibilityLabel="Delete"
            disabled={chosen.length === 0}
            onPress={async () => {
              if (await deleteAssets(chosen)) endSelecting()
            }}
          />
        </Stack.Toolbar>
      )}
      <LegendList
        data={assets}
        numColumns={columns}
        keyExtractor={(a) => a.id}
        renderItem={renderItem}
        extraData={`${size}:${selecting}:${selected.size}:${albums.length}`}
        estimatedItemSize={size + GAP}
        columnWrapperStyle={{ gap: GAP }}
        recycleItems
        initialScrollAtEnd
        drawDistance={size * 6}
        contentInsetAdjustmentBehavior="automatic"
        style={styles.list}
        ListFooterComponent={
          <View style={styles.footer}>
            <LimitedAccessNote />
            {done && (
              <Text style={styles.count}>
                {[counts.photos && `${counts.photos.toLocaleString()} ${counts.photos === 1 ? 'Photo' : 'Photos'}`,
                  counts.videos && `${counts.videos.toLocaleString()} ${counts.videos === 1 ? 'Video' : 'Videos'}`]
                  .filter(Boolean)
                  .join(', ') || 'No photos yet'}
              </Text>
            )}
          </View>
        }
      />
    </>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  footer: { paddingTop: 12, paddingBottom: 24, alignItems: 'center' },
  count: { color: PlatformColor('label'), fontSize: 15, fontWeight: '600' },
})
