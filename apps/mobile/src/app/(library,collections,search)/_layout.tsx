import { Stack } from 'expo-router'
import { PlatformColor } from 'react-native'

export const unstable_settings = { initialRouteName: 'index' }

const TITLES: Record<string, string> = { '(library)': 'Library', '(collections)': 'Collections', '(search)': 'Search' }

/**
 * Each tab is its own native stack, so a photo or an album opens inside the tab it was opened from,
 * under the same bar, and the tab bar stays where it is as it does in Photos.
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
      <Stack.Screen
        name="photo/[id]"
        options={{
          title: '',
          headerLargeTitle: false,
          headerBackButtonDisplayMode: 'minimal',
          // The viewer draws its own black, fading it in under the zoom.
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
    </Stack>
  )
}
