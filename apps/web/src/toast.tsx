import { useSyncExternalStore } from 'react'

let message: { text: string; id: number } | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

/** A short note at the bottom of the window that an action did what was asked. */
export function toast(text: string): void {
  message = { text, id: (message?.id ?? 0) + 1 }
  listeners.forEach((listener) => listener())
  clearTimeout(timer)
  timer = setTimeout(() => {
    message = null
    listeners.forEach((listener) => listener())
  }, 3000)
}

export function Toasts() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => message,
  )
  return (
    <div className="toasts" role="status" aria-live="polite">
      {current && (
        <div key={current.id} className="toast">
          {current.text}
        </div>
      )}
    </div>
  )
}
