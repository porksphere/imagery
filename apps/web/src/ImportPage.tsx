import type { ImportProgress } from '@imagery/takeout'
import { FileArchive, FolderOpen } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { formatBytes } from './format.ts'
import { chooseAgain, type ImportState, readChosen, startImport, stopImport, type TakeoutSummary, useImport } from './importer.ts'
import { navigate } from './router.ts'
import { chosenFiles, droppedFiles } from './upload.ts'

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`
const SHOWN_ALBUMS = 6
const SHOWN_FAILURES = 50

function Bar({ value, of }: { value: number; of: number }) {
  const percent = of > 0 ? Math.min(100, (value / of) * 100) : 0
  return (
    <div className="import-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <div style={{ width: `${percent}%` }} />
    </div>
  )
}

function What({ summary }: { summary: TakeoutSummary }) {
  const items = [summary.photos > 0 && plural(summary.photos, 'photo'), summary.videos > 0 && plural(summary.videos, 'video')].filter(Boolean).join(' and ')
  const albums = summary.albums.slice(0, SHOWN_ALBUMS).join(', ')
  const more = summary.albums.length - SHOWN_ALBUMS
  return (
    <>
      <p className="import-what">
        {items || 'No photos or videos'}, {formatBytes(summary.size)}
      </p>
      {summary.albums.length > 0 && (
        <p>
          In {plural(summary.albums.length, 'album')}: {albums}
          {more > 0 && `, and ${more.toLocaleString()} more`}.
        </p>
      )}
      {summary.trashed > 0 && <p className="hint">Left out: {plural(summary.trashed, 'that was', 'that were')} in Google Photos’ trash.</p>}
    </>
  )
}

function Counts({ progress }: { progress: ImportProgress }) {
  const lines = [
    progress.uploaded > 0 && `${progress.uploaded.toLocaleString()} imported`,
    progress.present > 0 && `${progress.present.toLocaleString()} already in your library, given what Google knew`,
    progress.deleted > 0 && `${progress.deleted.toLocaleString()} deleted in Imagery, left deleted`,
    progress.albums > 0 && `${plural(progress.albums, 'album')} made or added to`,
  ].filter(Boolean)
  if (lines.length === 0) return null
  return (
    <ul className="import-counts">
      {lines.map((line) => (
        <li key={line as string}>{line}</li>
      ))}
    </ul>
  )
}

function Failures({ progress }: { progress: ImportProgress }) {
  if (progress.failed.length === 0) return null
  const more = progress.failed.length - SHOWN_FAILURES
  return (
    <div className="import-failures">
      <h2>{plural(progress.failed.length, "thing couldn't be done", "things couldn't be done")}</h2>
      <ul>
        {progress.failed.slice(0, SHOWN_FAILURES).map((f, i) => (
          <li key={i}>
            <strong>{f.name}</strong> {f.error}
          </li>
        ))}
        {more > 0 && <li>and {more.toLocaleString()} more</li>}
      </ul>
    </div>
  )
}

function title(state: ImportState): string {
  switch (state.kind) {
    case 'idle':
    case 'ready':
      return 'Import from Google Photos'
    case 'reading':
      return 'Reading your Takeout'
    case 'importing':
      return state.stopping ? 'Stopping…' : 'Importing from Google Photos'
    case 'done':
      return state.progress.stopped ? 'Import stopped' : 'Imported from Google Photos'
    case 'failed':
      return state.summary ? "The import couldn't go on" : "This Takeout couldn't be read"
  }
}

/**
 * Brings a Google Takeout of Google Photos into the library: its zips, or the folder they were
 * extracted to, read in the browser and sent through the same API a phone backs up with
 * (docs/IMPORTING.md).
 */
export function ImportPage() {
  const state = useImport()
  const zips = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = 'Import from Google Photos · Imagery'
  }, [])

  const choosing = state.kind === 'idle' || state.kind === 'failed' || state.kind === 'ready' || state.kind === 'done'
  const choose = (input: HTMLInputElement) => {
    if (input.files?.length) readChosen(chosenFiles(input.files))
    input.value = ''
  }

  return (
    <div
      className="import-page"
      onDragOver={(e) => {
        if (!choosing || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        if (!choosing) return
        e.preventDefault()
        void droppedFiles(e.dataTransfer).then(readChosen)
      }}
    >
      <h1>{title(state)}</h1>

      {state.kind === 'idle' && (
        <>
          <p className="hint">
            Bring your photos and videos over with what Google Photos knew about them: when each was taken, its description, your favorites, the archive and your albums.
            Nothing changes in Google Photos.
          </p>
          <ol className="import-steps">
            <li>
              At{' '}
              <a href="https://takeout.google.com" target="_blank" rel="noreferrer">
                takeout.google.com
              </a>
              , deselect everything, then choose Google Photos.
            </li>
            <li>Ask for .zip files, of any size. Google emails you when they are ready: download every part.</li>
            <li>Choose them all here, or the folder you extracted them to. Nothing needs unpacking.</li>
          </ol>
        </>
      )}

      {state.kind === 'reading' && (
        <>
          <Bar value={state.read} of={state.of} />
          <p className="hint">{state.of > 0 ? `Read what Google knew about ${state.read.toLocaleString()} of ${state.of.toLocaleString()}` : 'Looking through the files'}</p>
        </>
      )}

      {state.kind === 'ready' && (
        <>
          <What summary={state.summary} />
          <p className="hint">Photos already in your library aren’t sent again. You can use the rest of Imagery while it runs; keep this tab open.</p>
        </>
      )}

      {state.kind === 'importing' && (
        <>
          <Bar value={state.progress?.bytes ?? 0} of={state.progress?.size ?? 1} />
          <p>
            {state.progress
              ? `${state.progress.done.toLocaleString()} of ${plural(state.progress.total, 'item')} · ${formatBytes(state.progress.bytes)} of ${formatBytes(state.progress.size)}`
              : 'Starting'}
          </p>
          {state.progress && <Counts progress={state.progress} />}
          <p className="hint">You can use the rest of Imagery meanwhile. Closing this tab stops the import; importing again carries on where it left off.</p>
        </>
      )}

      {state.kind === 'done' && (
        <>
          <Counts progress={state.progress} />
          {state.progress.uploaded + state.progress.present + state.progress.deleted === 0 && state.progress.failed.length === 0 && <p>Nothing was imported.</p>}
          <Failures progress={state.progress} />
          {(state.progress.stopped || state.progress.failed.length > 0) && <p className="hint">Importing again sends only what isn’t in your library yet.</p>}
        </>
      )}

      {state.kind === 'failed' && <p className="error">{state.message}</p>}

      <div className="dialog-actions">
        {state.kind === 'idle' && (
          <>
            <button className="quiet import-choose" onClick={() => folder.current?.click()}>
              <FolderOpen size={18} />
              <span>Choose a folder</span>
            </button>
            <button className="primary import-choose" onClick={() => zips.current?.click()}>
              <FileArchive size={18} />
              <span>Choose the zips</span>
            </button>
          </>
        )}
        {state.kind === 'importing' && (
          <button className="quiet" onClick={stopImport} disabled={state.stopping}>
            Stop
          </button>
        )}
        {(state.kind === 'ready' || state.kind === 'done' || state.kind === 'failed') && (
          <button className="quiet" onClick={chooseAgain}>
            Choose others
          </button>
        )}
        {state.kind === 'ready' && (
          <button className="primary" onClick={startImport} disabled={state.summary.photos + state.summary.videos === 0}>
            Import
          </button>
        )}
        {((state.kind === 'done' && (state.progress.stopped || state.progress.failed.length > 0)) || (state.kind === 'failed' && state.summary)) && (
          <button className="primary" onClick={startImport}>
            {state.kind === 'done' && state.progress.stopped ? 'Carry on' : 'Try again'}
          </button>
        )}
        {state.kind === 'done' && !state.progress.stopped && state.progress.failed.length === 0 && (
          <button className="primary" onClick={() => navigate('/')}>
            Go to Photos
          </button>
        )}
      </div>
      {state.kind === 'idle' && <p className="hint import-drop">Or drop them here.</p>}

      <input ref={zips} type="file" multiple accept=".zip,application/zip" hidden onChange={(e) => choose(e.currentTarget)} />
      <input
        ref={(el) => {
          folder.current = el
          el?.setAttribute('webkitdirectory', '')
        }}
        type="file"
        hidden
        onChange={(e) => choose(e.currentTarget)}
      />
    </div>
  )
}
