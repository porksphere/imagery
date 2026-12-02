import { open } from 'node:fs/promises'

const ascii = (bytes: Uint8Array, at: number, text: string) => [...text].every((ch, i) => bytes[at + i] === ch.charCodeAt(0))

/**
 * Whether a file's first bytes are those of a photo or a video format the library takes: JPEG,
 * PNG, GIF, WebP, TIFF and the TIFF-based RAWs, BMP, JPEG XL, the ISO media family (HEIC, AVIF,
 * MP4, MOV, 3GP, CR3), Matroska and WebM, AVI, MPEG transport streams, and Fujifilm's and
 * Olympus's and Panasonic's RAWs. SVG and HTML are text, and never pass.
 */
export async function isMediaContent(path: string): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const head = new Uint8Array(400)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    return isMediaHead(head.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

export function isMediaHead(b: Uint8Array): boolean {
  if (b.length < 12) return false
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true // JPEG
  if (b[0] === 0x89 && ascii(b, 1, 'PNG')) return true
  if (ascii(b, 0, 'GIF8')) return true
  if (ascii(b, 0, 'RIFF') && (ascii(b, 8, 'WEBP') || ascii(b, 8, 'AVI '))) return true
  if (ascii(b, 0, 'II*\0') || ascii(b, 0, 'MM\0*')) return true // TIFF, DNG, NEF, ARW, CR2, PEF…
  if (ascii(b, 0, 'IIRO') || ascii(b, 0, 'IIRS') || ascii(b, 0, 'IIU\0')) return true // ORF, RW2
  if (ascii(b, 0, 'FUJIFILMCCD-RAW')) return true // RAF
  if (ascii(b, 0, 'BM') && [12, 40, 52, 56, 108, 124].includes(b[14]!) && b[15] === 0 && b[16] === 0 && b[17] === 0) return true
  if (b[0] === 0xff && b[1] === 0x0a) return true // JPEG XL codestream
  if (ascii(b, 4, 'JXL ')) return true // JPEG XL container
  if (ascii(b, 4, 'ftyp')) return true // HEIC, AVIF, MP4, MOV, M4V, 3GP, CR3
  if (ascii(b, 4, 'moov') || ascii(b, 4, 'mdat') || ascii(b, 4, 'wide') || ascii(b, 4, 'free')) return true // older QuickTime
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true // Matroska, WebM
  // MPEG transport streams: a sync byte every 188 bytes, after a 4-byte timestamp in M2TS (AVCHD's .mts).
  if ([0, 4].some((at) => b[at] === 0x47 && b[at + 188] === 0x47 && b[at + 376] === 0x47)) return true
  return false
}
