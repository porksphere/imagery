import type { UploadFileRole } from '@imagery/contracts'
import { classify, extname, groupFolder, isMedia } from '@imagery/contracts/files'
import { readText, type SourceFile } from './source.ts'

export interface TakeoutFile {
  role: UploadFileRole
  /** The name it is uploaded under: its name before Google shortened or numbered it, where Google kept that. */
  name: string
  source: SourceFile
}

/** One photo or video, as Google Photos knew it. */
export interface TakeoutItem {
  /** The original first, then a Live Photo's video or an edited copy. */
  files: TakeoutFile[]
  /** When Google says it was taken, in milliseconds UTC. */
  takenAt: number | null
  description: string | null
  favorite: boolean
  archived: boolean
  /** The keys of the albums it is in. */
  albums: string[]
}

export interface TakeoutAlbum {
  key: string
  name: string
}

export interface Takeout {
  items: TakeoutItem[]
  albums: TakeoutAlbum[]
  /** Photos and videos that were in Google's trash, left out. */
  trashed: number
  /** The bytes of every file to import. */
  size: number
}

/** What Google's JSON beside a photo says about it. */
export interface Described {
  title: string | null
  takenAt: number | null
  description: string | null
  favorite: boolean
  archived: boolean
  trashed: boolean
}

/**
 * Reads what a Google Takeout of Google Photos holds, from its zips' files or from the folder it was
 * extracted to: every photo and video with what Google knew about it, and the albums. Takeout splits
 * one export across many zips with no regard for which files go together, so all of them are read
 * at once.
 */
export async function readTakeout(sources: SourceFile[], onRead?: (read: number, of: number) => void): Promise<Takeout> {
  const byPath = new Map<string, SourceFile>()
  for (const s of sources) {
    const path = s.path.replaceAll('\\', '/').normalize('NFC')
    if (!byPath.has(path)) byPath.set(path, s)
  }
  const files = [...byPath].map(([path, source]) => ({ path, source, name: baseName(path), dir: dirName(path) }))

  const jsons = files.filter((f) => f.name.toLowerCase().endsWith('.json'))
  const described = new Map<string, Described>()
  const albumNames = new Map<string, string>()
  let read = 0
  await eachAtOnce(jsons, 8, async (f) => {
    let json: unknown
    try {
      json = JSON.parse(await readText(f.source))
    } catch {
      json = null
    }
    const meta = describe(json)
    if (meta) described.set(f.path, meta)
    else {
      const album = albumName(json)
      if (album !== null) albumNames.set(f.dir, album || baseName(f.dir))
    }
    onRead?.(++read, jsons.length)
  })
  if (described.size === 0) throw new Error("This isn't a Google Takeout of Google Photos: none of its files says what Google knew about a photo.")

  // Google Photos' own folder is the one above the folders its JSON files sit in, whatever the
  // account's language names it; anything else a Takeout holds (Drive, say) is left alone.
  const roots = new Set<string>()
  for (const path of described.keys()) roots.add(dirName(dirName(path)))
  const folders = new Map<string, { media: typeof files; jsons: typeof files }>()
  for (const f of files) {
    if (!roots.has(dirName(f.dir))) continue
    const folder = folders.get(f.dir) ?? { media: [], jsons: [] }
    if (described.has(f.path)) folder.jsons.push(f)
    else if (isMedia(f.name) && !f.name.startsWith('.')) folder.media.push(f)
    folders.set(f.dir, folder)
  }

  const items: TakeoutItem[] = []
  const seen = new Map<string, TakeoutItem>()
  const trashedKeys = new Set<string>()
  const albums: TakeoutAlbum[] = []
  let trashed = 0
  // Folders that aren't albums first, so a photo is filed from its year's folder rather than an album's copy.
  const order = [...folders].sort(([a], [b]) => Number(albumNames.has(a)) - Number(albumNames.has(b)) || a.localeCompare(b))
  for (const [dir, folder] of order) {
    const album = albumNames.get(dir)
    if (album !== undefined && folder.media.length > 0) albums.push({ key: dir, name: album })

    folder.media.sort((a, b) => a.name.localeCompare(b.name))
    const names = folder.media.map((f) => f.name)
    const meta = new Map<string, Described>()
    const taken = new Set<string>()
    for (const j of folder.jsons) {
      const d = described.get(j.path)!
      const name = describedFile(j.name, d.title, names, taken)
      if (name === null) continue
      taken.add(name)
      meta.set(name, d)
    }

    const named = folder.media.map((f) => ({ name: f.name, file: f }))
    for (const [orphan, original] of editedCopies(names, meta)) {
      const entry = named.find((n) => n.name === orphan)!
      entry.name = `${stemOf(original)} (edited)${extname(orphan)}`
    }

    for (const group of groupFolder(named)) {
      const members: { role: UploadFileRole; name: string; file: (typeof files)[number] }[] = [
        { role: 'original', name: group.original.name, file: group.original.file },
      ]
      if (group.pairedVideo) members.push({ role: 'paired_video', name: group.pairedVideo.name, file: group.pairedVideo.file })
      if (group.rendition) members.push({ role: 'rendition', name: group.rendition.name, file: group.rendition.file })
      const d = members.map((m) => meta.get(m.file.name)).find(Boolean) ?? null
      // The same photo sits in its year's folder and in each album's, as identical copies with
      // identical JSON: one item, in every album.
      const key = d ? `${d.title ?? group.original.file.name}|${d.takenAt}|${group.original.file.source.size}` : null
      if (d?.trashed) {
        if (!key || !trashedKeys.has(key)) trashed++
        if (key) trashedKeys.add(key)
        continue
      }
      const renamed = withTitle(members, d?.title ?? null)
      const same = key ? seen.get(key) : undefined
      if (same) {
        if (album !== undefined && !same.albums.includes(dir)) same.albums.push(dir)
        continue
      }
      const item: TakeoutItem = {
        files: renamed.map((m) => ({ role: m.role, name: m.name, source: m.file.source })),
        takenAt: d?.takenAt ?? null,
        description: d?.description ?? null,
        favorite: d?.favorite ?? false,
        archived: d?.archived ?? false,
        albums: album !== undefined ? [dir] : [],
      }
      if (key) seen.set(key, item)
      items.push(item)
    }
  }
  const size = items.reduce((sum, item) => sum + item.files.reduce((s, f) => s + f.source.size, 0), 0)
  return { items, albums: albums.filter((a) => items.some((i) => i.albums.includes(a.key))), trashed, size }
}

export function describe(json: unknown): Described | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const j = json as Record<string, unknown>
  if (!('photoTakenTime' in j) && !('creationTime' in j)) return null
  const seconds = (field: unknown) => {
    const value = Number((field as { timestamp?: unknown } | null)?.timestamp)
    return Number.isFinite(value) && value > 0 ? value * 1000 : null
  }
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
  return {
    title: text(j.title),
    // When it was uploaded, for the few photos Google has no other date for: still nearer than today.
    takenAt: seconds(j.photoTakenTime) ?? seconds(j.creationTime),
    description: text(j.description),
    favorite: j.favorited === true,
    archived: j.archived === true,
    trashed: j.trashed === true,
  }
}

/** An album's name, from the JSON Google puts in each album's folder under a name in the account's language. */
function albumName(json: unknown): string | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const title = (json as { title?: unknown }).title
  return typeof title === 'string' ? title.trim().slice(0, 120) : null
}

const SUPPLEMENTAL = '.supplemental-metadata'
/** Takeout cuts a long name down, the JSON's sooner than its photo's, so a JSON this long may name only the start of its photo's. */
const SHORTENED_AT = 40

/**
 * Which of a folder's files a Google JSON describes. Its name is the photo's with `.json` after it,
 * since 2024 with `.supplemental-metadata` between, either cut short when long; a second photo of the
 * same name, `IMG_1234(1).jpg`, has its number moved to the end, `IMG_1234.jpg(1).json`. The title
 * inside is the photo's name as it was uploaded, which the file kept unless Google numbered it.
 */
export function describedFile(jsonName: string, title: string | null, names: readonly string[], taken: ReadonlySet<string>): string | null {
  let base = jsonName.replace(/\.json$/i, '')
  let counter: string | null = null
  const numbered = /^(.*)\((\d+)\)$/.exec(base)
  if (numbered) {
    base = numbered[1]!
    counter = numbered[2]!
  }
  const candidates = [base]
  for (let k = SUPPLEMENTAL.length; k >= 1; k--) {
    if (base.toLowerCase().endsWith(SUPPLEMENTAL.slice(0, k))) {
      candidates.unshift(base.slice(0, -k))
      break
    }
  }
  const free = names.filter((n) => !taken.has(n))
  const exactly = (want: string) => free.find((n) => n === want) ?? free.find((n) => n.toLowerCase() === want.toLowerCase()) ?? null
  const numberedName = (name: string) => (counter === null ? name : `${stemOf(name)}(${counter})${name.slice(stemOf(name).length)}`)

  for (const c of candidates) {
    const hit = exactly(numberedName(c))
    if (hit) return hit
  }
  if (title) {
    const hit = exactly(numberedName(title))
    if (hit) return hit
  }
  if (jsonName.length >= SHORTENED_AT) {
    for (const c of candidates) {
      const start = c.toLowerCase()
      const hits = free.filter((n) => n.toLowerCase().startsWith(start) && (counter === null || n.includes(`(${counter})`)))
      if (hits.length === 1) return hits[0]!
      const titled = title ? hits.filter((n) => title.toLowerCase().startsWith(stemOf(n).replace(/\(\d+\)$/, '').toLowerCase())) : []
      if (titled.length === 1) return titled[0]!
    }
  }
  return null
}

/**
 * Edited copies Google made, by the names of their originals. Google gives every photo a JSON, so
 * a photo without one is a version of one that has: a Live Photo's video (which the folder's
 * grouping pairs by name), or an edit saved as `IMG_1234-edited.jpg`, its suffix in the account's
 * language. A video's edit is a video, and a photo's a picture.
 */
export function editedCopies(names: readonly string[], described: ReadonlyMap<string, unknown>): Map<string, string> {
  const edits = (name: string) => classify(name) === 'image' || classify(name) === 'video'
  const originals = names.filter((n) => described.has(n) && edits(n)).sort((a, b) => stemOf(b).length - stemOf(a).length)
  const copies = new Map<string, string>()
  const used = new Set<string>()
  for (const orphan of names) {
    if (described.has(orphan) || !edits(orphan)) continue
    const stem = stemOf(orphan).toLowerCase()
    const original = originals.find((o) => !used.has(o) && classify(o) === classify(orphan) && stem.startsWith(`${stemOf(o).toLowerCase()}-`))
    if (!original) continue
    used.add(original)
    copies.set(orphan, original)
  }
  return copies
}

/** The group under its photo's own name where Google shortened or numbered the file's, each member keeping its own ending. */
function withTitle<M extends { name: string }>(members: M[], title: string | null): M[] {
  const original = members[0]!
  if (!title || extname(title) !== extname(original.name)) return members
  const from = stemOf(original.name)
  const to = stemOf(title)
  if (from === to || !members.every((m) => m.name.toLowerCase().startsWith(from.toLowerCase()))) return members
  return members.map((m) => ({ ...m, name: `${to}${m.name.slice(from.length)}` }))
}

const stemOf = (name: string) => name.slice(0, name.length - extname(name).length)
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const dirName = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

async function eachAtOnce<T>(list: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length) await work(list[next++]!)
    }),
  )
}
