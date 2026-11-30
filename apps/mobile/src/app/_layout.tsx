import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router'
import { NativeTabs } from 'expo-router/native-tabs'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useColorScheme } from 'react-native'
import { DiagnosticsPanel } from '@/components/DiagnosticsPanel'
import { installDiagnostics } from '@/lib/diagnostics'

installDiagnostics()

/** The system's tab bar, as Photos has it: Library and Collections, and search set apart. */
export default function RootLayout() {
  const scheme = useColorScheme()
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={scheme === 'dark' ? DarkTheme : DefaultTheme}>
        <NativeTabs minimizeBehavior="never" sidebarAdaptable>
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
        <DiagnosticsPanel />
      </ThemeProvider>
    </GestureHandlerRootView>
  )
}
