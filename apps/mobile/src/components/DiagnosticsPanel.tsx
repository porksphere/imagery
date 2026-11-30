import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { showDiagnostics, useDiagnostics } from '@/lib/diagnostics'

/** The launch log over everything, to be screenshotted. Temporary. */
export function DiagnosticsPanel() {
  const { lines, shown } = useDiagnostics()
  const insets = useSafeAreaInsets()
  if (!shown) return null
  return (
    <View style={[styles.panel, { top: insets.top + 8, bottom: insets.bottom + 8 }]}>
      <View style={styles.head}>
        <Text style={styles.title}>Diagnostics</Text>
        <Pressable onPress={() => showDiagnostics(false)} hitSlop={12}>
          <Text style={styles.close}>Close</Text>
        </Pressable>
      </View>
      <ScrollView>
        <Text selectable style={styles.text}>
          {lines.join('\n')}
        </Text>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    left: 8,
    right: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.88)',
  },
  head: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  title: { color: 'white', fontWeight: '700' },
  close: { color: '#6cf', fontWeight: '600' },
  text: { color: '#cfc', fontFamily: 'Menlo', fontSize: 10, lineHeight: 13 },
})
