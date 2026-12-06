import { api, type UploadFileRole } from '@imagery/contracts'
import { groupFolder } from '@imagery/contracts/files'
import { useSyncExternalStore } from 'react'
import { addToAlbum } from './albums.ts'
import { ApiError, change, completeUpload, createUpload, newId, share, uploadCheck } from './api.ts'
import { libraryChanged } from './library.ts'
import { toast } from './toast.tsx'

/** A file and where it sat in what was chosen or dropped (`Trip/IMG_0001.HEIC`), which decides what it goes with. */
export interface Picked {
  file: File
  path: string
}

export type UploadState = 'waiting' | 'preparing' | 'sending' | 'uploaded' | 'present' | 'restored' | 'failed'

/** Where an upload goes: into the account's library (and an album of its own, if one is open), or through a link into its album. */
export type UploadTarget = { kind: 'library'; albumId: string | null } | { kind: 'link'; token: string }

export interface UploadItem {
  readonly id: number
  readonly name: string
  readonly files: readonly { role: UploadFileRole; file: File }[]
  readonly size: number
  readonly target: UploadTarget
  state: UploadState
  /** Bytes the server has, of `size`. */
  sent: number
  error: string | null
  checksums: string[] | null
  /** The server's upload, kept across a retry so the parts it already has aren't sent again. */
  upload: { id: string; partSize: number; parts: number[]; done: Set<string> } | null
}

export interface Uploads {
  readonly items: readonly UploadItem[]
  /** Files chosen that aren't photos or videos, or that the library wouldn't take. */
  readonly leftOut: number
}

const FINISHED: ReadonlySet<UploadState> = new Set(['uploaded', 'present', 'restored', 'failed'])
export const isFinished = (item: UploadItem) => FINISHED.has(item.state)

let items: UploadItem[] = []
let leftOut = 0
let snapshot: Uploads = { items, leftOut }
let nextId = 1
const queue: UploadItem[] = []
const listeners = new Set<() => void>()

let frame = 0
/** Progress arrives many times a second per part; the tray draws it once a frame. */
function emit() {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    snapshot = { items: [...items], leftOut }
    listeners.forEach((listener) => listener())
  })
}

export function useUploads(): Uploads {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => snapshot,
  )
}

const busy = () => items.some((item) => !isFinished(item))

window.addEventListener('beforeunload', (e) => {
  if (busy()) e.preventDefault()
})

/**
 * Uploads what was chosen or dropped, grouped as the server's scanner would group the same files in
 * a folder (a Live Photo's still and video, a RAW and its JPEG, an iPhone edit, its adjustments),
 * into the album being looked at if there is one.
 */
export function upload(picked: Picked[], target: UploadTarget): void {
  const byFolder = new Map<string, Picked[]>()
  for (const p of picked) {
    // `._IMG_0001.HEIC` is macOS's resource fork beside the photo, not a photo.
    if (p.file.name.startsWith('.')) continue
    const folder = p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/')) : ''
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), p])
  }
  let used = 0
  for (const list of byFolder.values()) {
    for (const group of groupFolder(list.map((p) => ({ name: p.file.name, file: p.file })))) {
      const files: { role: UploadFileRole; file: File }[] = [{ role: 'original', file: group.original.file }]
      if (group.pairedVideo) files.push({ role: 'paired_video', file: group.pairedVideo.file })
      if (group.rendition) files.push({ role: 'rendition', file: group.rendition.file })
      if (group.adjustments) files.push({ role: 'adjustments', file: group.adjustments.file })
      used += files.length
      const item: UploadItem = {
        id: nextId++,
        name: group.original.name,
        files,
        size: files.reduce((sum, f) => sum + f.file.size, 0),
        target,
        state: 'waiting',
        sent: 0,
        error: null,
        checksums: null,
        upload: null,
      }
      items.push(item)
      queue.push(item)
    }
  }
  leftOut += picked.length - used
  emit()
  pump()
}

/** Sends the ones that failed again, from the parts the server doesn't have yet. */
export function retryFailed(): void {
  for (const item of items) {
    if (item.state !== 'failed') continue
    item.state = 'waiting'
    item.error = null
    queue.push(item)
  }
  emit()
  pump()
}

/** Clears the tray once nothing is left to send. */
export function clearFinished(): void {
  if (busy()) return
  items = []
  leftOut = 0
  emit()
}

const WORKERS = 2
let running = 0

function pump() {
  while (running < WORKERS && queue.length > 0) {
    const item = queue.shift()!
    running++
    void send(item).finally(() => {
      running--
      if (queue.length > 0) pump()
      else if (running === 0) void drained()
    })
  }
}

const albumAdds = new Map<string, string[]>()
let changedTimer: ReturnType<typeof setTimeout> | undefined
const arrived = new Set<() => void>()

/** Calls `listener` a moment after photos arrive through a link, for its page to read the album again. */
export function onLinkUploads(listener: () => void): () => void {
  arrived.add(listener)
  return () => arrived.delete(listener)
}

function finish(item: UploadItem, state: UploadState, assetId: string | null) {
  item.state = state
  item.sent = item.size
  item.upload = null
  const target = item.target
  if (target.kind === 'library' && target.albumId && assetId) albumAdds.set(target.albumId, [...(albumAdds.get(target.albumId) ?? []), assetId])
  emit()
  // The grid reads its photos again a moment after they arrive, not once per photo.
  clearTimeout(changedTimer)
  changedTimer = setTimeout(() => {
    libraryChanged()
    arrived.forEach((listener) => listener())
  }, 2000)
}

async function drained() {
  const adds = [...albumAdds]
  albumAdds.clear()
  for (const [albumId, assetIds] of adds) {
    try {
      await addToAlbum(albumId, assetIds)
    } catch (err) {
      toast(`Uploaded, but couldn't add to the album: ${message(err)}`)
    }
  }
}

function message(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return err.message === 'sign in first' ? 'Signed out. Sign in again and retry.' : err.message
  if (err instanceof ApiError && err.status === 410) return 'This link has expired.'
  if (err instanceof TypeError) return "Couldn't reach the server."
  return err instanceof Error ? err.message : String(err)
}

async function send(item: UploadItem): Promise<void> {
  try {
    item.state = 'preparing'
    emit()
    if (!item.checksums) {
      const sums: string[] = []
      for (const { file } of item.files) sums.push(await sha256(file))
      item.checksums = sums
    }
    const checksums = item.checksums
    const target = item.target
    // A link is never asked whether its owner has a photo: that is the owner's to know. The upload
    // itself answers for the album.
    if (target.kind === 'library') {
      const [found] = (await retrying(() => uploadCheck([checksums[0]!]))).results
      // A photo already there with no edit still takes the one chosen with it. One it has stays: the library's is the later.
      if (found?.status === 'present' && (found.edited || !item.files.some((f) => f.role === 'rendition'))) return finish(item, 'present', found.assetId)
      // Chosen again, a photo in the trash comes back out of it rather than in twice.
      if (found?.status === 'trashed' && found.assetId) {
        await retrying(() => change([{ type: 'SetTrashed', opId: newId(), assetId: found.assetId!, value: false }]))
        return finish(item, 'restored', found.assetId)
      }
    }
    if (!item.upload) {
      const modified = item.files[0]!.file.lastModified
      const request = {
        files: item.files.map(({ role, file }, i) => ({ role, name: file.name, size: file.size, checksum: checksums[i]! })),
        ...(modified > 0 && { modifiedAt: modified, modifiedOffset: -new Date(modified).getTimezoneOffset() }),
      }
      // The server asks for the files it wants by their place: all of them, or only an edit for a photo it has.
      const partsOf = (wanted: { index: number; parts: number }[]) => item.files.map((_, i) => wanted.find((f) => f.index === i)?.parts ?? 0)
      if (target.kind === 'library') {
        const created = await retrying(() => createUpload(request))
        if (created.status === 'present') return finish(item, 'present', created.asset.id)
        item.upload = { id: created.uploadId, partSize: created.partSize, parts: partsOf(created.files), done: new Set() }
      } else {
        const created = await retrying(() => share.createUpload(target.token, request))
        if (created.status === 'present') return finish(item, 'present', created.assetId)
        item.upload = { id: created.uploadId, partSize: created.partSize, parts: partsOf(created.files), done: new Set() }
      }
    }
    item.state = 'sending'
    emit()
    const { id, partSize, parts, done } = item.upload
    const doneBytes = () =>
      item.files.reduce((sum, { file }, i) => {
        let bytes = 0
        for (let part = 0; part < parts[i]!; part++) if (done.has(`${i}:${part}`)) bytes += Math.min(partSize, file.size - part * partSize)
        return sum + bytes
      }, 0)
    for (const [index, { file }] of item.files.entries()) {
      for (let part = 0; part < parts[index]!; part++) {
        if (done.has(`${index}:${part}`)) continue
        const start = part * partSize
        const before = doneBytes()
        await retrying(() =>
          putPart(target, id, index, part, file.slice(start, Math.min(file.size, start + partSize)), (loaded) => {
            item.sent = before + loaded
            emit()
          }),
        )
        done.add(`${index}:${part}`)
      }
    }
    const assetId =
      target.kind === 'library' ? (await retrying(() => completeUpload(id))).asset.id : (await retrying(() => share.completeUpload(target.token, id))).assetId
    finish(item, 'uploaded', assetId)
  } catch (err) {
    // An upload the server no longer has (given up after a week, or after a failed check) starts over.
    if (err instanceof ApiError && (err.status === 404 || err.status === 409 || err.status === 422)) item.upload = null
    item.state = 'failed'
    item.error = message(err)
    emit()
  }
}

let hasher: Worker | null = null
let nextHash = 1
const hashing = new Map<number, { resolve: (checksum: string) => void; reject: (err: Error) => void }>()

/** The file's SHA-256, from a worker (hash-worker.ts), so hashing a folder of videos never stalls the page. */
function sha256(file: File): Promise<string> {
  if (!hasher) {
    hasher = new Worker(new URL('./hash-worker.ts', import.meta.url), { type: 'module' })
    hasher.onmessage = ({ data }: MessageEvent<{ id: number; checksum?: string; error?: string }>) => {
      const waiting = hashing.get(data.id)
      hashing.delete(data.id)
      if (data.checksum) waiting?.resolve(data.checksum)
      else waiting?.reject(new Error(`Couldn't read the file: ${data.error}`))
    }
  }
  const id = nextHash++
  return new Promise((resolve, reject) => {
    hashing.set(id, { resolve, reject })
    hasher!.postMessage({ id, file })
  })
}

/** A part sent with XMLHttpRequest, since fetch can't say how much of a body has gone. */
function putPart(target: UploadTarget, uploadId: string, file: number, part: number, body: Blob, progress: (loaded: number) => void): Promise<void> {
  const base = target.kind === 'library' ? api.uploads : `${api.share(target.token)}/uploads`
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', `${base}/${uploadId}/files/${file}/parts/${part}`)
    xhr.upload.onprogress = (e) => progress(e.loaded)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve()
      let error = xhr.statusText
      try {
        error = (JSON.parse(xhr.responseText) as { error?: string }).error ?? error
      } catch {
        // Not the server's JSON: its status text says enough.
      }
      reject(new ApiError(xhr.status, error))
    }
    xhr.onerror = () => reject(new TypeError('network error'))
    xhr.send(body)
  })
}

/** Tries again after a dropped connection or a server error, waiting longer each time; a refusal is final. */
async function retrying<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt()
    } catch (err) {
      const transient = err instanceof TypeError || (err instanceof ApiError && err.status >= 500)
      if (!transient || tries === 5) throw err
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (tries - 1)))
    }
  }
}

/** The files of a drop, folders walked; read during the drop event, as a browser allows only then. */
export function droppedFiles(data: DataTransfer): Promise<Picked[]> {
  const entries = [...data.items]
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => Boolean(e))
  if (entries.length === 0) return Promise.resolve([...data.files].map((file) => ({ file, path: file.name })))
  return Promise.all(entries.map(walk)).then((lists) => lists.flat())
}

async function walk(entry: FileSystemEntry): Promise<Picked[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    return [{ file, path: entry.fullPath.replace(/^\//, '') }]
  }
  if (!entry.isDirectory) return []
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  const children: FileSystemEntry[] = []
  // A directory reader hands entries over in batches, and an empty batch means there are no more.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) break
    children.push(...batch)
  }
  return (await Promise.all(children.map(walk))).flat()
}

/** The files of a file input, by their place in the folder chosen if a folder was. */
export const chosenFiles = (list: FileList): Picked[] => [...list].map((file) => ({ file, path: file.webkitRelativePath || file.name }))
