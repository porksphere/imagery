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
      {/* Photos' info: a sheet up over the photo, from the info button or a swipe up. */}
      <Stack.Screen
        name="info"
        options={{
          presentation: 'formSheet',
          sheetAllowedDetents: [0.55, 1],
          sheetGrabberVisible: true,
          headerShown: false,
        }}
      />
    </Stack>
  )
}
