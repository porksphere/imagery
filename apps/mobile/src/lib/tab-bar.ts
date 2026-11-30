import { useEffect, useSyncExternalStore } from 'react'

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
