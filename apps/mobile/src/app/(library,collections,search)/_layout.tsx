import { Stack } from 'expo-router'
import { PlatformColor } from 'react-native'

export const unstable_settings = { initialRouteName: 'index' }

const TITLES: Record<string, string> = { '(library)': 'Library', '(collections)': 'Collections', '(search)': 'Search' }

/**
 * Each tab is its own native stack, so an album opens inside the tab it was opened from, under the
 * same bar, as it does in Photos.
 */
export default function TabStack({ segment }: { segment: string }) {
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
      <Stack.Screen name="index" options={{ title: TITLES[segment] ?? 'Library' }} />
      <Stack.Screen name="album/[id]" options={{ title: '' }} />
      {/* Over the grid with no system animation: the grid stays where it is underneath, and the
          viewer draws the move itself, the photo flying between its tile and the screen. */}
      <Stack.Screen
        name="photo"
        options={{
          presentation: 'containedTransparentModal',
          animation: 'none',
          headerShown: false,
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
    </Stack>
  )
}
