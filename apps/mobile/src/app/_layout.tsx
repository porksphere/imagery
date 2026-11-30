import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router'
import { NativeTabs } from 'expo-router/native-tabs'
import { useColorScheme } from 'react-native'
import { useTabBarHidden } from '@/lib/tab-bar'

// The theme's background paints each stack's container, which shows around a page as it recedes
// under the zoom into the viewer: React Navigation's own is a light grey, and a native app's is
// black, its window's.
const THEMES = {
  light: { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: 'black' } },
  dark: { ...DarkTheme, colors: { ...DarkTheme.colors, background: 'black' } },
}

/** The system's tab bar, as Photos has it: Library and Collections, and search set apart. */
export default function RootLayout() {
  const scheme = useColorScheme()
  const hidden = useTabBarHidden()
  return (
    <ThemeProvider value={scheme === 'dark' ? THEMES.dark : THEMES.light}>
      <NativeTabs minimizeBehavior="never" sidebarAdaptable hidden={hidden}>
        <NativeTabs.Trigger name="(library)">
          <NativeTabs.Trigger.Label>Library</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'photo.on.rectangle', selected: 'photo.fill.on.rectangle.fill' }} />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(collections)">
          <NativeTabs.Trigger.Label>Collections</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'rectangle.stack', selected: 'rectangle.stack.fill' }} />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(search)" role="search">
          <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
    </ThemeProvider>
  )
}
