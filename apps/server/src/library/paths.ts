import { extname, join, relative, sep } from 'node:path'

/** Library paths are stored `/`-separated and NFC-normalized, whatever the OS and its filesystem hand back. */
export function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/').normalize('NFC')
}

export function toAbs(root: string, rel: string): string {
  return rel === '' ? root : join(root, ...rel.split('/'))
}

export function dirOf(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i === -1 ? '' : rel.slice(0, i)
}

export function baseOf(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

export function joinRel(...parts: string[]): string {
  return parts.filter((p) => p !== '').join('/')
}

export const META_DIR = '.imagery'

const IGNORED_NAMES = new Set([
  'thumbs.db',
  'desktop.ini',
  '@eadir',
  '#recycle',
  '#snapshot',
  '$recycle.bin',
  'system volume information',
])

const IGNORED_SUFFIXES = ['.tmp', '.temp', '.part', '.partial', '.crdownload', '.download', '.imagery-partial']

/** Skipped by the scanner and the watcher: OS clutter, NAS thumbnail folders, and files still being written. */
export function isIgnoredName(name: string): boolean {
  if (name.startsWith('.')) return true
  if (name.startsWith('~$')) return true
  const lower = name.toLowerCase()
  if (IGNORED_NAMES.has(lower)) return true
  return IGNORED_SUFFIXES.some((s) => lower.endsWith(s))
}

export function isIgnoredRel(rel: string): boolean {
  return rel.split('/').some(isIgnoredName)
}

export type FileClass = 'image' | 'raw' | 'video' | 'sidecar' | 'adjustments' | 'other'

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.avif', '.tif', '.tiff', '.bmp', '.jxl'])
const RAW = new Set(['.dng', '.cr2', '.cr3', '.nef', '.nrw', '.arw', '.raf', '.orf', '.rw2', '.pef', '.srw', '.3fr', '.iiq'])
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.3gp', '.mkv', '.webm', '.avi', '.mts', '.m2ts'])

export function classify(name: string): FileClass {
  const ext = extname(name).toLowerCase()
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

/** Containers whose creation dates are UTC by specification rather than the camera's wall clock. */
export function datesAreUtc(name: string): boolean {
  return ['.mp4', '.mov', '.m4v', '.3gp'].includes(extname(name).toLowerCase())
}

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

/** A name that is safe on Windows, macOS and Linux alike. */
export function sanitizeName(name: string, fallback = 'file'): string {
  let out = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim()
  if (out === '') out = fallback
  const ext = extname(out)
  const stem = out.slice(0, out.length - ext.length)
  if (RESERVED.test(stem)) out = `_${out}`
  if (out.length > 200) out = out.slice(0, 200 - ext.length) + ext
  return out
}
