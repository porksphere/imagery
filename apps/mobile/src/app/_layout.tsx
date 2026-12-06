import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router'
import { NativeTabs } from 'expo-router/native-tabs'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useEffect, useState } from 'react'
import { useColorScheme } from 'react-native'
import { NewerData } from '@/components/NewerData'
import { installBackup } from '@/core/backup'
import { databaseIsNewer } from '@/core/db'
import { installServerSync } from '@/core/sync'
import { installLocalPlaces } from '@/core/device'
import { installArchive } from '@/lib/archive'
import { installPlaces } from '@/lib/places'
import { installServerAlbums } from '@/lib/server-albums'
import { installWatchdog } from '@/lib/trace'

export default function RootLayout() {
  // Asked before anything opens the database: every `install` below reads it.
  const [newer, setNewer] = useState(databaseIsNewer)
  return newer ? <NewerData onStartedOver={() => setNewer(false)} /> : <App />
}

/** The system's tab bar, as Photos has it: Library and Collections, and search set apart. */
function App() {
  const scheme = useColorScheme()
  useEffect(installWatchdog, [])
  useEffect(installBackup, [])
  useEffect(installServerSync, [])
  useEffect(installServerAlbums, [])
  useEffect(installArchive, [])
  useEffect(installLocalPlaces, [])
  useEffect(installPlaces, [])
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
      </ThemeProvider>
    </GestureHandlerRootView>
  )
}
