import { useEffect, useRef, useSyncExternalStore } from 'react'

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
  const ref = useRef<HTMLDivElement>(null)
  // A modal <dialog> is in the browser's top layer, above any z-index. A popover shown after it
  // enters that layer above it, so each toast is shown again to land over a dialog opened since.
  useEffect(() => {
    const el = ref.current
    if (!el?.showPopover) return
    if (el.matches(':popover-open')) el.hidePopover()
    if (current) el.showPopover()
  }, [current])
  return (
    <div ref={ref} popover="manual" className="toasts" role="status" aria-live="polite">
      {current && (
        <div key={current.id} className="toast">
          {current.text}
        </div>
      )}
    </div>
  )
}
