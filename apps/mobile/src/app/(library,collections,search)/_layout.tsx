import { Stack } from 'expo-router'
import { PlatformColor } from 'react-native'

// Only Library's first page is at "/": the app opens on the tab "/" resolves to, and with all three
// there the router broke the tie by file order, on Collections.
export const unstable_settings = {
  library: { anchor: 'index' },
  collections: { anchor: 'collections' },
  search: { anchor: 'search' },
}

const HOME: Record<string, { name: string; title: string }> = {
  '(library)': { name: 'index', title: 'Library' },
  '(collections)': { name: 'collections', title: 'Collections' },
  '(search)': { name: 'search', title: 'Search' },
}

/**
 * Each tab is its own native stack, so an album opens inside the tab it was opened from, under the
 * same bar, as it does in Photos.
 */
export default function TabStack({ segment }: { segment: string }) {
  const home = HOME[segment] ?? HOME['(library)']!
  return (
    <Stack
      screenOptions={{
        headerLargeTitle: true,
        headerTransparent: true,
        headerShadowVisible: false,
        headerLargeTitleShadowVisible: false,
        contentStyle: { backgroundColor: PlatformColor('systemBackground') },
      }}
    >
      <Stack.Screen name={home.name} options={{ title: home.title }} />
      <Stack.Screen name="album/[id]" options={{ title: '' }} />
      <Stack.Screen name="map" options={{ title: 'Map', headerLargeTitle: false }} />
      <Stack.Screen name="links" options={{ title: 'Shared Links', contentStyle: { backgroundColor: PlatformColor('systemGroupedBackground') } }} />
      <Stack.Screen name="shared/[token]" options={{ title: '' }} />
      <Stack.Screen name="link" options={{ title: '', headerLargeTitle: false }} />
      <Stack.Screen
        name="share-link"
        options={{
          presentation: 'modal',
          title: 'Share Link',
          headerLargeTitle: false,
          headerTransparent: false,
          contentStyle: { backgroundColor: PlatformColor('systemGroupedBackground') },
        }}
      />
      <Stack.Screen
        name="album-people"
        options={{
          presentation: 'modal',
          title: 'People',
          headerLargeTitle: false,
          headerTransparent: false,
          contentStyle: { backgroundColor: PlatformColor('systemGroupedBackground') },
        }}
      />
      <Stack.Screen
        name="account"
        options={{
          presentation: 'modal',
          title: 'Imagery Server',
          headerLargeTitle: false,
          headerTransparent: false,
          contentStyle: { backgroundColor: PlatformColor('systemGroupedBackground') },
        }}
      />
      {/* Over the whole window, tabs and all, with no system animation: the grid stays exactly as
          it is underneath, and the viewer draws the move itself, the photo flying between its tile
          and the screen. Hiding the tabs instead would re-lay the grid out under the viewer where
          they are a side column, and leave it scrolled past its end when they came back. */}
      <Stack.Screen
        name="photo"
        options={{
          presentation: 'transparentModal',
          animation: 'none',
          headerShown: false,
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
    </Stack>
  )
}
