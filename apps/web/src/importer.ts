import type { ImportProgress } from '@imagery/takeout'
import { useSyncExternalStore } from 'react'
import { refreshAlbums } from './albums.ts'
import type { ImportReply, ImportRequest, TakeoutSummary } from './import-worker.ts'
import { libraryChanged } from './library.ts'
import type { Picked } from './upload.ts'

export type { TakeoutSummary }

export type ImportState =
  | { kind: 'idle' }
  | { kind: 'reading'; read: number; of: number }
  | { kind: 'ready'; summary: TakeoutSummary }
  | { kind: 'importing'; summary: TakeoutSummary; progress: ImportProgress | null; stopping: boolean }
  | { kind: 'done'; summary: TakeoutSummary; progress: ImportProgress }
  | { kind: 'failed'; message: string; summary: TakeoutSummary | null }

let state: ImportState = { kind: 'idle' }
let worker: Worker | null = null
const listeners = new Set<() => void>()

function set(next: ImportState): void {
  state = next
  listeners.forEach((listener) => listener())
}

const summaryOf = (s: ImportState) => ('summary' in s ? s.summary : null)

function send(request: ImportRequest): void {
  if (!worker) {
    worker = new Worker(new URL('./import-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<ImportReply>) => {
      switch (data.kind) {
        case 'reading':
          return set({ kind: 'reading', read: data.read, of: data.of })
        case 'read':
          return set({ kind: 'ready', summary: data.summary })
        case 'progress':
          if (state.kind === 'importing') set({ ...state, progress: data.progress })
          return
        case 'done':
          libraryChanged()
          void refreshAlbums()
          return set({ kind: 'done', summary: summaryOf(state)!, progress: data.progress })
        case 'error':
          if (state.kind === 'importing') libraryChanged()
          return set({ kind: 'failed', message: data.message, summary: state.kind === 'importing' ? state.summary : null })
      }
    }
  }
  worker.postMessage(request)
}

/**
 * A Google Takeout import, kept here rather than in its page so that it goes on while the rest of
 * the app is used; only closing the tab stops it.
 */
export function useImport(): ImportState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}

export function readChosen(picked: Picked[]): void {
  if (state.kind === 'importing' || picked.length === 0) return
  set({ kind: 'reading', read: 0, of: 0 })
  send({ kind: 'read', files: picked })
}

export function startImport(): void {
  const summary = summaryOf(state)
  if (state.kind === 'importing' || !summary) return
  set({ kind: 'importing', summary, progress: null, stopping: false })
  send({ kind: 'start' })
}

export function stopImport(): void {
  if (state.kind !== 'importing') return
  set({ ...state, stopping: true })
  send({ kind: 'stop' })
}

/** Back to choosing, letting go of what was read. */
export function chooseAgain(): void {
  if (state.kind === 'importing') return
  worker?.terminate()
  worker = null
  set({ kind: 'idle' })
}

export const importBusy = () => state.kind === 'reading' || state.kind === 'importing'

window.addEventListener('beforeunload', (e) => {
  if (importBusy()) e.preventDefault()
})
