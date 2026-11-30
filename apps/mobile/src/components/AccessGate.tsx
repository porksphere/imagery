import { GlassView } from 'expo-glass-effect'
import { presentPermissionsPicker, usePermissions } from 'expo-media-library'
import type { ReactNode } from 'react'
import { Linking, PlatformColor, Pressable, StyleSheet, Text, View } from 'react-native'

/** Shows its children once the photo library may be read, and says why it can't be otherwise. */
export function AccessGate({ children }: { children: ReactNode }) {
  const [permission, request] = usePermissions()
  if (!permission) return null
  if (permission.granted) return <>{children}</>
  return (
    <View style={styles.center}>
      <Text style={styles.title}>Your photos stay yours</Text>
      <Text style={styles.body}>
        Imagery shows the photos on this iPhone, and backs them up only to a server you run. Allow access to see them here.
      </Text>
      <Pressable
        style={styles.button}
        onPress={() => (permission.canAskAgain ? request() : Linking.openSettings())}
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>{permission.canAskAgain ? 'Allow Access' : 'Open Settings'}</Text>
      </Pressable>
    </View>
  )
}

/** Where only some photos may be read, a way to choose more: on glass where it floats over the grid. */
export function LimitedAccessNote({ floating = false }: { floating?: boolean }) {
  const [permission] = usePermissions()
  if (permission?.accessPrivileges !== 'limited') return null
  const note = (
    <Pressable onPress={() => presentPermissionsPicker()} style={styles.note} accessibilityRole="button">
      <Text style={styles.noteText}>Imagery can see only the photos you chose. Choose more…</Text>
    </Pressable>
  )
  return floating ? <GlassView style={styles.capsule}>{note}</GlassView> : note
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: PlatformColor('label'), textAlign: 'center' },
  body: { fontSize: 16, color: PlatformColor('secondaryLabel'), textAlign: 'center', lineHeight: 22 },
  button: {
    marginTop: 8,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: PlatformColor('systemBlue'),
  },
  buttonText: { color: 'white', fontSize: 17, fontWeight: '600' },
  note: { padding: 16, alignItems: 'center' },
  capsule: { borderRadius: 999, overflow: 'hidden', marginHorizontal: 16 },
  noteText: { color: PlatformColor('systemBlue'), fontSize: 15 },
})
