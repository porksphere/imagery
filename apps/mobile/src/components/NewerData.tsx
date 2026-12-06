import { Alert, PlatformColor, Pressable, StyleSheet, Text, View } from 'react-native'
import { startOver } from '@/core/account'
import { APP_VERSION } from '@/core/app-version'

/**
 * In place of the whole app when a newer build's data is on this iPhone (docs/RELEASES.md → What a
 * newer build wrote): nothing here may read it, and what an older build wrote around it a newer
 * one would trust. Updating is the way on; starting over is the way out for someone who can't.
 */
export function NewerData({ onStartedOver }: { onStartedOver: () => void }) {
  const ask = () =>
    Alert.alert(
      'Start over on this iPhone?',
      'Imagery forgets what it knew here: your sign-in, which photos it had backed up, and anything still waiting to be sent. It works that out again once you sign in, which takes a while for a large library. No photo is deleted, here or on your server.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Start Over', style: 'destructive', onPress: () => void startOver().then(onStartedOver, (error) => Alert.alert('Couldn’t start over', String(error))) },
      ],
    )
  return (
    <View style={styles.center}>
      <Text style={styles.title}>Update Imagery</Text>
      <Text style={styles.body}>
        This iPhone last ran a newer Imagery than this one ({APP_VERSION}), and an older one can’t read what it saved. Update the app to carry on. Nothing
        was changed.
      </Text>
      <Pressable style={styles.button} onPress={ask} accessibilityRole="button">
        <Text style={styles.buttonText}>Start Over on This iPhone…</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12, backgroundColor: PlatformColor('systemBackground') },
  title: { fontSize: 22, fontWeight: '700', color: PlatformColor('label'), textAlign: 'center' },
  body: { fontSize: 16, color: PlatformColor('secondaryLabel'), textAlign: 'center', lineHeight: 22 },
  button: { marginTop: 8, paddingHorizontal: 22, paddingVertical: 12 },
  buttonText: { color: PlatformColor('systemRed'), fontSize: 17 },
})
