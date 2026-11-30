import { extname } from 'node:path'
import { classify } from './paths.ts'

export interface DiskFile {
  name: string
  rel: string
  size: number
  mtimeMs: number
  fileId: string
}

export interface FileGroup {
  original: DiskFile
  pairedVideo?: DiskFile
  rendition?: DiskFile
  adjustments?: DiskFile
  sidecar?: DiskFile
}

export type SecondaryRole = 'paired_video' | 'rendition' | 'adjustments' | 'sidecar'

export function secondaries(group: FileGroup): [SecondaryRole, DiskFile][] {
  const out: [SecondaryRole, DiskFile][] = []
  if (group.pairedVideo) out.push(['paired_video', group.pairedVideo])
  if (group.rendition) out.push(['rendition', group.rendition])
  if (group.adjustments) out.push(['adjustments', group.adjustments])
  if (group.sidecar) out.push(['sidecar', group.sidecar])
  return out
}

const stemOf = (name: string) => name.slice(0, name.length - extname(name).length).toLowerCase()

const LIVE_STILL = new Set(['.heic', '.heif', '.jpg', '.jpeg'])
const LIVE_MOTION = new Set(['.mov', '.mp4'])
const RAW_COMPANION = new Set(['.jpg', '.jpeg', '.heic', '.heif'])

/** Apple names an edited photo's rendition `IMG_E1234` beside `IMG_1234`. */
const APPLE_EDIT = /^img_e(\d{4})(.*)$/

/**
 * The files of one folder, grouped the way they belong together: a Live Photo's still and its
 * video, a RAW and the camera's JPEG, an iPhone edit beside its original, and each photo's
 * sidecar and adjustments.
 */
export function groupFolder(files: DiskFile[]): FileGroup[] {
  const media = files.filter((f) => ['image', 'raw', 'video'].includes(classify(f.name)))
  const sidecars = files.filter((f) => classify(f.name) === 'sidecar')
  const adjustments = files.filter((f) => classify(f.name) === 'adjustments')

  const renditions: DiskFile[] = []
  const byStem = new Map<string, DiskFile[]>()
  for (const f of media) {
    const stem = stemOf(f.name)
    if (APPLE_EDIT.test(stem) && classify(f.name) === 'image') {
      renditions.push(f)
      continue
    }
    const list = byStem.get(stem) ?? []
    list.push(f)
    byStem.set(stem, list)
  }

  const groups: FileGroup[] = []
  const groupsByStem = new Map<string, FileGroup[]>()
  const add = (stem: string, g: FileGroup) => {
    groups.push(g)
    groupsByStem.set(stem, [...(groupsByStem.get(stem) ?? []), g])
  }

  for (const [stem, list] of byStem) {
    const ext = (f: DiskFile) => extname(f.name).toLowerCase()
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
    const m = APPLE_EDIT.exec(stemOf(r.name))!
    const base = groupsByStem.get(`img_${m[1]}${m[2]}`)?.find((g) => !g.rendition && classify(g.original.name) !== 'video')
    if (base) base.rendition = r
    else add(stemOf(r.name), { original: r })
  }

  const byName = new Map<string, FileGroup>()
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

function isExactSidecar(s: DiskFile, byName: Map<string, FileGroup>): boolean {
  return byName.has(s.name.slice(0, -4).toLowerCase())
}

function onlyGroup(list: FileGroup[] | undefined): FileGroup | undefined {
  return list?.length === 1 ? list[0] : undefined
}
