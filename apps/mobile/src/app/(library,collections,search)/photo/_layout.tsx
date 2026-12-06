import { Stack } from 'expo-router'

/**
 * The viewer's own stack, inside the transparent modal the tab presents it in. Its bar is this
 * stack's, so the page can hide and show it (`headerShown`) on its own screen: flipped on the modal
 * itself, react-native-screens re-wraps the modal's content and remounts the page.
 */
export default function ViewerStack() {
  return (
    <Stack
      screenOptions={{
        headerTransparent: true,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: 'transparent' },
      }}
    >
      {/* The editor comes up over the photo it was opened from and goes the same way, as Photos'
          does. No swipe back: a drag across the photo is the crop's, and a ruler's. */}
      <Stack.Screen
        name="edit"
        options={{ title: '', headerBackVisible: false, animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: 'black' } }}
      />
    </Stack>
  )
}
