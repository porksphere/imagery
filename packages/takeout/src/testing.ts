import { crc32, deflateRawSync } from 'node:zlib'

export interface ZipInput {
  name: string
  data: Uint8Array | string
  deflate?: boolean
}

/** A zip of the files given, for tests: stored or deflated, and with zip64's records when asked, as a part over 4 GB has them. */
export function makeZip(files: ZipInput[], options: { zip64?: boolean } = {}): Uint8Array {
  const zip64 = options.zip64 ?? false
  const out: Buffer[] = []
  const list: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const data = Buffer.from(f.data)
    const body = f.deflate ? deflateRawSync(data) : data
    const name = Buffer.from(f.name)
    const method = f.deflate ? 8 : 0
    const localExtra = zip64 ? wide([data.length, body.length]) : Buffer.alloc(0)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(zip64 ? 45 : 20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(zip64 ? 0xffffffff : body.length, 18)
    local.writeUInt32LE(zip64 ? 0xffffffff : data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(localExtra.length, 28)
    out.push(local, name, localExtra, body)

    const centralExtra = zip64 ? wide([data.length, body.length, offset]) : Buffer.alloc(0)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(45, 4)
    head.writeUInt16LE(zip64 ? 45 : 20, 6)
    head.writeUInt16LE(0x800, 8)
    head.writeUInt16LE(method, 10)
    head.writeUInt32LE(crc32(data), 16)
    head.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20)
    head.writeUInt32LE(zip64 ? 0xffffffff : data.length, 24)
    head.writeUInt16LE(name.length, 28)
    head.writeUInt16LE(centralExtra.length, 30)
    head.writeUInt32LE(zip64 ? 0xffffffff : offset, 42)
    list.push(head, name, centralExtra)
    offset += 30 + name.length + localExtra.length + body.length
  }
  const directory = Buffer.concat(list)
  const tail: Buffer[] = []
  if (zip64) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(44n, 4)
    record.writeUInt16LE(45, 12)
    record.writeUInt16LE(45, 14)
    record.writeBigUInt64LE(BigInt(files.length), 24)
    record.writeBigUInt64LE(BigInt(files.length), 32)
    record.writeBigUInt64LE(BigInt(directory.length), 40)
    record.writeBigUInt64LE(BigInt(offset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8)
    locator.writeUInt32LE(1, 16)
    tail.push(record, locator)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 8)
  end.writeUInt16LE(zip64 ? 0xffff : files.length, 10)
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12)
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16)
  return new Uint8Array(Buffer.concat([...out, directory, ...tail, end]))
}

function wide(values: number[]): Buffer {
  const b = Buffer.alloc(4 + 8 * values.length)
  b.writeUInt16LE(1, 0)
  b.writeUInt16LE(8 * values.length, 2)
  values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i))
  return b
}

/** Google's JSON for a photo, with only what is asked for beside the dates. */
export function googleJson(title: string, takenAt: string, extra: Record<string, unknown> = {}): string {
  const seconds = String(Date.parse(takenAt) / 1000)
  return JSON.stringify({
    title,
    description: '',
    imageViews: '3',
    creationTime: { timestamp: seconds, formatted: takenAt },
    photoTakenTime: { timestamp: seconds, formatted: takenAt },
    geoData: { latitude: 0, longitude: 0, altitude: 0, latitudeSpan: 0, longitudeSpan: 0 },
    url: 'https://photos.google.com/photo/example',
    ...extra,
  })
}
