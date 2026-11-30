import { useSyncExternalStore } from 'react'

// Temporary, to find why the Library opened blank: a log of what the app did at launch, shown on
// the phone, since a release build reports nothing anywhere else.
const started = Date.now()
let lines: readonly string[] = []
let shown = false
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function note(message: string): void {
  lines = [...lines.slice(-119), `${String(Date.now() - started).padStart(6)}ms ${message}`]
  notify()
}

export function showDiagnostics(on: boolean): void {
  if (shown === on) return
  shown = on
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useDiagnostics(): { lines: readonly string[]; shown: boolean } {
  const current = useSyncExternalStore(subscribe, () => lines)
  const visible = useSyncExternalStore(subscribe, () => shown)
  return { lines: current, shown: visible }
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message} ${value.stack?.split('\n')[1]?.trim() ?? ''}`
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

let installed = false
export function installDiagnostics(): void {
  if (installed) return
  installed = true
  for (const level of ['error', 'warn'] as const) {
    const original = console[level]
    console[level] = (...args: unknown[]) => {
      note(`${level}: ${args.map(describe).join(' ').slice(0, 300)}`)
      original(...args)
    }
  }
  const errorUtils = (globalThis as { ErrorUtils?: { getGlobalHandler(): (e: unknown, fatal?: boolean) => void; setGlobalHandler(h: (e: unknown, fatal?: boolean) => void): void } }).ErrorUtils
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler()
    errorUtils.setGlobalHandler((error, fatal) => {
      note(`${fatal ? 'FATAL' : 'error'}: ${describe(error).slice(0, 400)}`)
      previous(error, fatal)
    })
  }
  note('launch')
}
