import { MEDIA_EXTENSIONS } from '@imagery/contracts/files'
import { AlertCircle, Check, ChevronDown, ChevronUp, FileArchive, FileImage, FolderUp, LoaderCircle, RotateCcw, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatBytes } from './format.ts'
import { navigate } from './router.ts'
import { chosenFiles, clearFinished, droppedFiles, isFinished, retryFailed, type UploadItem, type UploadTarget, upload, useUploads } from './upload.ts'

const ACCEPT = ['image/*', 'video/*', ...MEDIA_EXTENSIONS, '.aae'].join(',')

/**
 * The bar's Upload button: photos and videos, or a whole folder of them, from the computer, into
 * the album being looked at if there is one.
 */
export function UploadButton({ target, label = 'Upload' }: { target: UploadTarget; label?: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', escape)
    }
  }, [open])

  const chosen = (input: HTMLInputElement) => {
    if (input.files?.length) upload(chosenFiles(input.files), target)
    input.value = ''
  }

  return (
    <div className="picker" ref={ref}>
      <button className="quiet icon labelled" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <Upload size={20} />
        <span>{label}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false)
              files.current?.click()
            }}
          >
            <FileImage size={18} />
            <span className="menu-name">Photos and videos</span>
          </button>
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false)
              folder.current?.click()
            }}
          >
            <FolderUp size={18} />
            <span className="menu-name">A folder</span>
          </button>
          {target.kind === 'library' && (
            <button
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setOpen(false)
                navigate('/import')
              }}
            >
              <FileArchive size={18} />
              <span className="menu-name">From Google Photos</span>
            </button>
          )}
          <p className="menu-note">Or drop them anywhere on the page.</p>
        </div>
      )}
      <input ref={files} type="file" multiple accept={ACCEPT} hidden onChange={(e) => chosen(e.currentTarget)} />
      <input ref={(el) => {
        folder.current = el
        el?.setAttribute('webkitdirectory', '')
      }} type="file" hidden onChange={(e) => chosen(e.currentTarget)} />
    </div>
  )
}

/** Photos and folders dragged in from the computer, dropped anywhere on the window. */
export function DropTarget({ target, into }: { target: UploadTarget | null; into: string | null }) {
  const [over, setOver] = useState(false)
  const current = useRef(target)
  useEffect(() => {
    current.current = target
  }, [target])

  useEffect(() => {
    // Enter and leave fire for every element crossed, so the overlay counts them rather than trusting one.
    let depth = 0
    const hasFiles = (e: DragEvent) => current.current !== null && (e.dataTransfer?.types.includes('Files') ?? false)
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setOver(true)
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setOver(false)
    }
    const overIt = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setOver(false)
      const target = current.current!
      void droppedFiles(e.dataTransfer!).then((picked) => picked.length > 0 && upload(picked, target))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', overIt)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', overIt)
      window.removeEventListener('drop', drop)
    }
  }, [])

  if (!over) return null
  return (
    <div className="drop-target" aria-hidden="true">
      <div className="drop-card">
        <Upload size={36} />
        <strong>Drop to upload</strong>
        <span>{into ? `Into ${into}` : 'Photos, videos and whole folders'}</span>
      </div>
    </div>
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

function stateText(item: UploadItem): string {
  switch (item.state) {
    case 'waiting':
      return 'Waiting'
    case 'preparing':
      return 'Preparing'
    case 'sending':
      return `${Math.floor((item.sent / Math.max(1, item.size)) * 100)}%`
    case 'uploaded':
      return 'Uploaded'
    case 'present':
      return 'Already in your library'
    case 'restored':
      return 'Back from the trash'
    case 'failed':
      return item.error ?? 'Failed'
  }
}

function StateIcon({ item }: { item: UploadItem }) {
  if (item.state === 'failed') return <AlertCircle size={16} className="upload-failed" />
  if (isFinished(item)) return <Check size={16} className="upload-done" />
  if (item.state === 'waiting') return <span className="upload-dot" />
  return <LoaderCircle size={16} className="spin" />
}

/** The rows shown open: failures first, then what is moving, then the latest finished; never thousands. */
function shownRows(items: readonly UploadItem[]): UploadItem[] {
  const failed = items.filter((i) => i.state === 'failed')
  const moving = items.filter((i) => i.state === 'preparing' || i.state === 'sending')
  const finished = items.filter((i) => isFinished(i) && i.state !== 'failed').slice(-40).reverse()
  return [...failed, ...moving, ...finished].slice(0, 100)
}

/** What is uploading, in a card at the window's corner, as Google Photos shows it. */
export function UploadTray() {
  const { items, leftOut } = useUploads()
  const [expanded, setExpanded] = useState(false)
  if (items.length === 0 && leftOut === 0) return null

  const finished = items.filter(isFinished).length
  const failed = items.filter((i) => i.state === 'failed').length
  const present = items.filter((i) => i.state === 'present').length
  const restored = items.filter((i) => i.state === 'restored').length
  const uploaded = items.filter((i) => i.state === 'uploaded').length
  const active = finished < items.length
  const total = items.reduce((sum, i) => sum + i.size, 0)
  const sent = items.reduce((sum, i) => sum + (i.state === 'failed' ? 0 : i.sent), 0)

  const title = active
    ? `Uploading ${Math.min(finished + 1, items.length).toLocaleString()} of ${plural(items.length, 'item')}`
    : failed > 0
      ? `${plural(failed, 'item')} couldn't be uploaded`
      : uploaded > 0
        ? `Uploaded ${plural(uploaded, 'item')}`
        : 'Nothing new to upload'
  const notes = [
    active && total > 0 ? `${formatBytes(sent)} of ${formatBytes(total)}` : null,
    !active && failed > 0 && uploaded > 0 ? `${plural(uploaded, 'item')} uploaded` : null,
    present > 0 ? `${plural(present, 'was', 'were')} already in your library` : null,
    restored > 0 ? `${plural(restored, 'came', 'came')} back from the trash` : null,
    leftOut > 0 ? `${plural(leftOut, 'file')} left out, not photos or videos` : null,
  ].filter(Boolean)

  return (
    <section className="upload-tray" aria-label="Uploads">
      <header className="upload-head">
        <div className="upload-title">
          <strong>{title}</strong>
          {notes.length > 0 && <span>{notes.join(' · ')}</span>}
        </div>
        {!active && failed > 0 && (
          <button className="quiet icon" onClick={retryFailed} aria-label="Retry" title="Retry">
            <RotateCcw size={18} />
          </button>
        )}
        {items.length > 0 && (
          <button className="quiet icon" onClick={() => setExpanded((e) => !e)} aria-label={expanded ? 'Hide details' : 'Show details'} aria-expanded={expanded}>
            {expanded ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
          </button>
        )}
        {!active && (
          <button className="quiet icon" onClick={clearFinished} aria-label="Close" title="Close">
            <X size={18} />
          </button>
        )}
      </header>
      {active && (
        <div className="upload-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((sent / Math.max(1, total)) * 100)}>
          <div style={{ width: `${(sent / Math.max(1, total)) * 100}%` }} />
        </div>
      )}
      {expanded && items.length > 0 && (
        <ul className="upload-list">
          {shownRows(items).map((item) => (
            <li key={item.id} className="upload-row">
              <StateIcon item={item} />
              <span className="upload-name" title={item.name}>
                {item.name}
                {item.files.length > 1 && <span className="upload-extra"> +{item.files.length - 1}</span>}
              </span>
              <span className={`upload-state${item.state === 'failed' ? ' upload-failed' : ''}`} title={stateText(item)}>
                {stateText(item)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
