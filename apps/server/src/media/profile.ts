/** The most of a colour profile one of a JPEG's segments holds: 65533 bytes, less what says which piece it is. */
const PIECE = 65519

/** A JPEG with a colour profile put in it, after the header it opens with, where a profile is looked for. */
export function withProfile(jpeg: Buffer, profile: Uint8Array): Buffer {
  let at = 2
  if (jpeg[at] === 0xff && jpeg[at + 1] === 0xe0) at += 2 + jpeg.readUInt16BE(at + 2)
  const pieces = Math.ceil(profile.length / PIECE)
  const parts: Uint8Array[] = [jpeg.subarray(0, at)]
  for (let n = 0; n < pieces; n++) {
    const piece = profile.subarray(n * PIECE, (n + 1) * PIECE)
    const head = Buffer.alloc(18)
    head.writeUInt16BE(0xffe2, 0)
    head.writeUInt16BE(16 + piece.length, 2)
    head.write('ICC_PROFILE\0', 4, 'latin1')
    head[16] = n + 1
    head[17] = pieces
    parts.push(head, piece)
  }
  return Buffer.concat([...parts, jpeg.subarray(at)])
}
