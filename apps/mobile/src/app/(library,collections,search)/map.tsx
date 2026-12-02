import { router, Stack } from 'expo-router'
import { StyleSheet, Text, View } from 'react-native'
import { useAccount } from '@/core/account'
import { listKey, scopeKey } from '@/lib/library'
import { placeTitle } from '@imagery/places'
import { aroundPoint, useMapPoints } from '@/lib/map'
import { placeFor } from '@/lib/places'
import { noteOrigin } from '@/lib/viewer-transition'
import { PhotoMapView } from '../../../modules/imagery-media'

/**
 * Photos' Places: every photo that says where it was taken, on the system's map. A photo opens in
 * the viewer, among the others taken at the same spot; a cluster opens the photos in its area,
 * under the name of the place.
 */
export default function MapScreen() {
  const account = useAccount()
  const points = useMapPoints()
  return (
    <>
      <Stack.Screen options={{ title: 'Map', headerLargeTitle: false }} />
      {PhotoMapView ? (
        <PhotoMapView
          style={StyleSheet.absoluteFill}
          ids={points.ids}
          latitudes={points.latitudes}
          longitudes={points.longitudes}
          serverUrl={account?.url ?? null}
          serverToken={account?.token ?? null}
          onOpen={({ nativeEvent: { id } }) => {
            const i = points.ids.indexOf(id)
            if (i === -1) return
            noteOrigin(id, null, () => Promise.resolve(null))
            const scope = { kind: 'area' as const, ...aroundPoint(points.latitudes[i]!, points.longitudes[i]!) }
            router.push({ pathname: '/photo/[id]', params: { id, scope: listKey(scope, 'all') } })
          }}
          onArea={({ nativeEvent: { south, west, north, east, latitude, longitude, count } }) => {
            const place = placeFor(latitude, longitude)
            const id = scopeKey({ kind: 'area', south, west, north, east })
            router.push({ pathname: '/album/[id]', params: { id, title: place ? placeTitle(place) : `${count.toLocaleString()} Photos` } })
          }}
        />
      ) : (
        <View style={styles.center}>
          <Text>This build of Imagery has no map.</Text>
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
