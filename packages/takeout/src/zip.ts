import type { SourceFile } from './source.ts'

const END = 0x06054b50
const END64_LOCATOR = 0x07064b50
const END64 = 0x06064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const UNKNOWN32 = 0xffffffff
/** Small enough to read with its header in one go: Takeout's JSON files, of which there is one a photo. */
const SMALL = 64 * 1024

interface Entry {
  name: string
  flags: number
  method: number
  compressed: number
  size: number
  local: number
  nameLength: number
  extraLength: number
}

/**
 * The files in a zip, from the list at its end: nothing else is read until a file is opened. Zip64 is
 * read, since Takeout's parts run to 50 GB; files stored as they are or deflated are, which is every
 * file Takeout writes.
 */
export async function readZip(zip: Blob): Promise<SourceFile[]> {
  const tailStart = Math.max(0, zip.size - 22 - 0xffff)
  const tail = await view(zip, tailStart, zip.size)
  let end = -1
  for (let at = tail.byteLength - 22; at >= 0; at--) {
    if (tail.getUint32(at, true) === END) {
      end = at
      break
    }
  }
  if (end < 0) throw new Error("isn't a zip file")
  let count = tail.getUint16(end + 10, true)
  let listSize = tail.getUint32(end + 12, true)
  let listAt = tail.getUint32(end + 16, true)
  if (count === 0xffff || listSize === UNKNOWN32 || listAt === UNKNOWN32) {
    const locator = end - 20
    if (locator < 0 || tail.getUint32(locator, true) !== END64_LOCATOR) throw new Error("isn't a zip file Imagery can read")
    const recordAt = Number(tail.getBigUint64(locator + 8, true))
    const record = await view(zip, recordAt, recordAt + 56)
    if (record.getUint32(0, true) !== END64) throw new Error("isn't a zip file Imagery can read")
    count = Number(record.getBigUint64(32, true))
    listSize = Number(record.getBigUint64(40, true))
    listAt = Number(record.getBigUint64(48, true))
  }

  const list = await view(zip, listAt, listAt + listSize)
  const bytes = new Uint8Array(list.buffer, list.byteOffset, list.byteLength)
  const files: SourceFile[] = []
  let at = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > list.byteLength || list.getUint32(at, true) !== CENTRAL) throw new Error('the zip file is damaged')
    const flags = list.getUint16(at + 8, true)
    const method = list.getUint16(at + 10, true)
    let compressed = list.getUint32(at + 20, true)
    let size = list.getUint32(at + 24, true)
    const nameLength = list.getUint16(at + 28, true)
    const extraLength = list.getUint16(at + 30, true)
    const commentLength = list.getUint16(at + 32, true)
    let local = list.getUint32(at + 42, true)
    const name = decodeName(bytes.subarray(at + 46, at + 46 + nameLength), flags)
    for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength; ) {
      const id = list.getUint16(x, true)
      const length = list.getUint16(x + 2, true)
      if (id === 1) {
        // Only the fields too large for their place in the header are here, in this order.
        let field = x + 4
        const wide = () => {
          const value = Number(list.getBigUint64(field, true))
          field += 8
          return value
        }
        if (size === UNKNOWN32) size = wide()
        if (compressed === UNKNOWN32) compressed = wide()
        if (local === UNKNOWN32) local = wide()
      }
      x += 4 + length
    }
    at += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    files.push(entryFile(zip, { name, flags, method, compressed, size, local, nameLength, extraLength }))
  }
  return files
}

function entryFile(zip: Blob, e: Entry): SourceFile {
  let start: Promise<number> | null = null
  const dataStart = () =>
    (start ??= view(zip, e.local, e.local + 30).then((head) => {
      if (head.getUint32(0, true) !== LOCAL) throw new Error(`${e.name} is damaged in its zip file`)
      return e.local + 30 + head.getUint16(26, true) + head.getUint16(28, true)
    }))

  const raw = async (): Promise<Blob> => {
    if (e.compressed <= SMALL && start === null) {
      // The local header's own extra field is usually the central one's or shorter, so this one read
      // nearly always holds the header and the data together.
      const guess = 30 + e.nameLength + e.extraLength + 256 + e.compressed
      const buffer = new Uint8Array(await zip.slice(e.local, e.local + guess).arrayBuffer())
      const head = new DataView(buffer.buffer)
      if (head.getUint32(0, true) !== LOCAL) throw new Error(`${e.name} is damaged in its zip file`)
      const offset = 30 + head.getUint16(26, true) + head.getUint16(28, true)
      if (offset + e.compressed <= buffer.byteLength) return new Blob([buffer.subarray(offset, offset + e.compressed)])
    }
    const from = await dataStart()
    return zip.slice(from, from + e.compressed)
  }

  const readable = () => {
    if (e.flags & 1) throw new Error(`${e.name} is encrypted in its zip file`)
    if (e.method !== 0 && e.method !== 8) throw new Error(`${e.name} is compressed in a way Imagery can't read`)
  }

  return {
    path: e.name,
    size: e.size,
    async blob() {
      if (e.method !== 0 || e.flags & 1) return null
      const from = await dataStart()
      return zip.slice(from, from + e.size)
    },
    async stream() {
      readable()
      const data = (await raw()).stream() as ReadableStream<Uint8Array>
      return e.method === 0 ? data : data.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    },
  }
}

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer())
}

const utf8 = new TextDecoder('utf-8', { fatal: true })
const latin1 = new TextDecoder('latin1')

/** UTF-8 when the zip says so, and when it doesn't but the name reads as UTF-8, as Takeout's do. */
function decodeName(bytes: Uint8Array, flags: number): string {
  try {
    return utf8.decode(bytes).normalize('NFC')
  } catch {
    if (flags & 0x800) throw new Error('the zip file is damaged')
    return latin1.decode(bytes).normalize('NFC')
  }
}
