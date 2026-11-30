import { useSyncExternalStore } from 'react'

let aspectRatioGrid = false
const listeners = new Set<() => void>()

/** Photos' Aspect Ratio Grid: every grid shows whole pictures in their squares, or crops them to fill. */
export function useAspectRatioGrid(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => aspectRatioGrid,
  )
  return [on, setAspectRatioGrid]
}

function setAspectRatioGrid(on: boolean) {
  aspectRatioGrid = on
  for (const listener of listeners) listener()
}
