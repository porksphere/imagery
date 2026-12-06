/**
 * Which files are photos and videos, and which belong together, by their names alone: the rules the
 * server's scanner groups a folder by, shared so that a browser or a phone uploading a folder's files
 * sends them in the same groups the scanner would find them in.
 */

export type FileClass = 'image' | 'raw' | 'video' | 'sidecar' | 'adjustments' | 'other'

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.avif', '.tif', '.tiff', '.bmp', '.jxl'])
const RAW = new Set(['.dng', '.cr2', '.cr3', '.nef', '.nrw', '.arw', '.raf', '.orf', '.rw2', '.pef', '.srw', '.3fr', '.iiq'])
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.3gp', '.mkv', '.webm', '.avi', '.mts', '.m2ts'])

/** Every extension the library takes as a photo or a video, for a file picker to offer. */
export const MEDIA_EXTENSIONS: readonly string[] = [...IMAGE, ...RAW, ...VIDEO]

/** The extension, lowercased, with its dot: `.heic`. Empty for a name without one. */
export function extname(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

export function classify(name: string): FileClass {
  const ext = extname(name)
  if (IMAGE.has(ext)) return 'image'
  if (RAW.has(ext)) return 'raw'
  if (VIDEO.has(ext)) return 'video'
  if (ext === '.xmp') return 'sidecar'
  if (ext === '.aae') return 'adjustments'
  return 'other'
}

export function isMedia(name: string): boolean {
  const c = classify(name)
  return c === 'image' || c === 'raw' || c === 'video'
}

export interface FileGroup<F> {
  original: F
  pairedVideo?: F
  rendition?: F
  adjustments?: F
  sidecar?: F
}

const stemOf = (name: string) => name.slice(0, name.length - extname(name).length).toLowerCase()

const LIVE_STILL = new Set(['.heic', '.heif', '.jpg', '.jpeg'])
const LIVE_MOTION = new Set(['.mov', '.mp4'])
const RAW_COMPANION = new Set(['.jpg', '.jpeg', '.heic', '.heif'])

/** Apple names an edited photo's rendition `IMG_E1234` beside `IMG_1234`. */
const APPLE_EDIT = /^img_e(\d{4})(.*)$/
/** Imagery names one `IMG_1234 (edited)` beside `IMG_1234`, the suffix a clash adds kept at the end. */
const EDITED_COPY = /^(.*) \(edited\)((?: \(\d+\))?)$/

/** The stem of the photo an edited rendition belongs to, or null for a name that isn't one. */
function editedFrom(stem: string): string | null {
  const apple = APPLE_EDIT.exec(stem)
  if (apple) return `img_${apple[1]}${apple[2]}`
  const copy = EDITED_COPY.exec(stem)
  return copy ? `${copy[1]}${copy[2]}` : null
}

const baseOf = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

/**
 * Whether a photo's rendition is an edit of it, by the two names: a RAW's JPEG from the camera is a
 * rendition too, and shares its name.
 */
export function isEditedCopy(original: string, rendition: string): boolean {
  return editedFrom(stemOf(baseOf(rendition))) === stemOf(baseOf(original))
}

export type FileRole = 'original' | 'paired_video' | 'rendition' | 'adjustments'
type SecondaryRole = Exclude<FileRole, 'original'>

const GROUPED_AS = { original: 'original', paired_video: 'pairedVideo', rendition: 'rendition', adjustments: 'adjustments' } as const

/**
 * What a photo's other file is named beside it, for the rules below to group them by: its Live
 * Photo's video and its adjustments by its own name, its edit as `IMG_1234 (edited)`. A number a
 * clash gave the photo stays last: `IMG_1234 (2).jpg` has `IMG_1234 (edited) (2).jpg`.
 */
export function nameBeside(original: string, role: SecondaryRole, from: string): string {
  const stem = original.slice(0, original.length - extname(original).length)
  if (role === 'adjustments') return `${stem}.AAE`
  const ext = from.slice(from.length - extname(from).length)
  if (role === 'paired_video') return `${stem}${ext}`
  const numbered = /^(.*) (\(\d+\))$/.exec(stem)
  return numbered ? `${numbered[1]} (edited) ${numbered[2]}${ext}` : `${stem} (edited)${ext}`
}

/**
 * The names an upload's files are filed under, the original first, so that the folder alone puts
 * them back together: as sent where the rules below group them already (a Live Photo's two halves,
 * a RAW and its JPEG), and otherwise named after the original. An iPhone sends an edit as
 * `FullSizeRender.jpg` with `Adjustments.plist`, which say nothing of the photo they belong to.
 */
export function filedNames(files: { role: FileRole; name: string }[]): string[] {
  const groups = groupFolder(files)
  if (groups.length === 1 && files.every((f) => groups[0]![GROUPED_AS[f.role]] === f)) return files.map((f) => f.name)
  const original = files[0]!.name
  return files.map((f) => (f.role === 'original' ? f.name : nameBeside(original, f.role, f.name)))
}

/**
 * The files of one folder, grouped the way they belong together: a Live Photo's still and its
 * video, a RAW and the camera's JPEG, an edit beside its original (a photo's or a video's), and
 * each one's sidecar and adjustments.
 */
export function groupFolder<F extends { name: string }>(files: F[]): FileGroup<F>[] {
  const media = files.filter((f) => ['image', 'raw', 'video'].includes(classify(f.name)))
  const sidecars = files.filter((f) => classify(f.name) === 'sidecar')
  const adjustments = files.filter((f) => classify(f.name) === 'adjustments')

  const renditions: F[] = []
  const byStem = new Map<string, F[]>()
  for (const f of media) {
    const stem = stemOf(f.name)
    if (editedFrom(stem) !== null && classify(f.name) !== 'raw') {
      renditions.push(f)
      continue
    }
    const list = byStem.get(stem) ?? []
    list.push(f)
    byStem.set(stem, list)
  }

  const groups: FileGroup<F>[] = []
  const groupsByStem = new Map<string, FileGroup<F>[]>()
  const add = (stem: string, g: FileGroup<F>) => {
    groups.push(g)
    groupsByStem.set(stem, [...(groupsByStem.get(stem) ?? []), g])
  }

  for (const [stem, list] of byStem) {
    const ext = (f: F) => extname(f.name)
    const stills = list.filter((f) => classify(f.name) === 'image')
    const raws = list.filter((f) => classify(f.name) === 'raw')
    const videos = list.filter((f) => classify(f.name) === 'video')
    if (list.length === 2 && stills.length === 1 && videos.length === 1 && LIVE_STILL.has(ext(stills[0]!)) && LIVE_MOTION.has(ext(videos[0]!))) {
      add(stem, { original: stills[0]!, pairedVideo: videos[0]! })
    } else if (list.length === 2 && raws.length === 1 && stills.length === 1 && RAW_COMPANION.has(ext(stills[0]!))) {
      add(stem, { original: raws[0]!, rendition: stills[0]! })
    } else {
      for (const f of list) add(stem, { original: f })
    }
  }

  for (const r of renditions) {
    // A video's edit is a video and a photo's a picture: an edited Live Photo's video isn't the photo's edit.
    const video = classify(r.name) === 'video'
    const base = groupsByStem.get(editedFrom(stemOf(r.name))!)?.find((g) => !g.rendition && (classify(g.original.name) === 'video') === video)
    if (base) base.rendition = r
    else add(stemOf(r.name), { original: r })
  }

  const byName = new Map<string, FileGroup<F>>()
  for (const g of groups) byName.set(g.original.name.toLowerCase(), g)
  // `photo.jpg.xmp` (darktable, digiKam) names its photo exactly; `photo.xmp` (Adobe) only by stem.
  const ordered = [...sidecars].sort((a, b) => Number(isExactSidecar(b, byName)) - Number(isExactSidecar(a, byName)))
  for (const s of ordered) {
    const exact = byName.get(s.name.slice(0, -4).toLowerCase())
    const target = exact ?? onlyGroup(groupsByStem.get(stemOf(s.name)))
    if (target && !target.sidecar) target.sidecar = s
  }

  for (const a of adjustments) {
    const target = onlyGroup(groupsByStem.get(stemOf(a.name)))
    if (target && !target.adjustments) target.adjustments = a
  }

  return groups
}

function isExactSidecar<F extends { name: string }>(s: F, byName: Map<string, FileGroup<F>>): boolean {
  return byName.has(s.name.slice(0, -4).toLowerCase())
}

function onlyGroup<F extends { name: string }>(list: FileGroup<F>[] | undefined): FileGroup<F> | undefined {
  return list?.length === 1 ? list[0] : undefined
}
