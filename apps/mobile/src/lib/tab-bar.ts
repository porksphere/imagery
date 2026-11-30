import { type NativeStackNavigationProp, useNavigation } from 'expo-router'
import { useEffect, useState, useSyncExternalStore } from 'react'

// A count, not a flag: a screen pushed over another that hides the bar must not bring it back
// when the first gives its hold up.
let hides = 0
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function hide(): () => void {
  hides += 1
  if (hides === 1) notify()
  let released = false
  return () => {
    if (released) return
    released = true
    hides -= 1
    if (hides === 0) notify()
  }
}

export function useTabBarHidden(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => hides > 0,
  )
}

/** Hides the tab bar while `on`: UIKit's `hidesBottomBarWhenPushed`, which expo-router doesn't expose. */
export function useHidesTabBar(on: boolean): void {
  useEffect(() => (on ? hide() : undefined), [on])
}

/**
 * Whether the calling screen is on screen or arriving, false from the moment a transition away
 * starts, so what it holds is given back alongside the system's animation and not after it. A
 * swipe away that is let go of brings it back.
 */
export function useShown(): boolean {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>()
  const [shown, setShown] = useState(true)
  useEffect(() => {
    const offs = [
      navigation.addListener('transitionStart', (e) => setShown(!e.data.closing)),
      navigation.addListener('transitionEnd', (e) => {
        if (!e.data.closing) setShown(true)
      }),
    ]
    return () => {
      for (const off of offs) off()
    }
  }, [navigation])
  return shown
}
