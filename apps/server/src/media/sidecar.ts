import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { ExifTool } from 'exiftool-vendored'

export const EXIFTOOL_CONFIG = fileURLToPath(new URL('./exiftool.config', import.meta.url))

/** The fields Imagery writes to a sidecar, each only when it was changed from Imagery. */
export type SidecarField = 'favorite' | 'archived' | 'rating' | 'description' | 'date'

export interface SidecarValues {
  favorite: boolean
  archived: boolean
  rating: number | null
  description: string | null
  local: string
  offset: number | null
}

const EMPTY = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`

function xmpDate(local: string, offset: number | null): string {
  const base = local.replace(/^(\d{4})-(\d{2})-(\d{2})T/, '$1:$2:$3 ')
  if (offset === null) return base
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return `${base}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
}

/**
 * Writes the given fields into a sidecar, creating it if there is none. exiftool edits a sidecar
 * another program wrote in place and keeps everything it holds that Imagery doesn't own.
 */
export async function writeSidecar(exiftool: ExifTool, abs: string, fields: Set<SidecarField>, values: SidecarValues): Promise<void> {
  if (!existsSync(abs)) await writeFile(abs, EMPTY)
  const tags: Record<string, string | number | boolean | null> = {}
  // A false flag is no flag at all, so a sidecar stays as small as what was changed.
  if (fields.has('favorite')) tags['XMP-imagery:Favorite'] = values.favorite ? true : null
  if (fields.has('archived')) tags['XMP-imagery:Archived'] = values.archived ? true : null
  if (fields.has('rating')) tags['XMP-xmp:Rating'] = values.rating
  if (fields.has('description')) tags['XMP-dc:Description'] = values.description
  if (fields.has('date')) tags['XMP-exif:DateTimeOriginal'] = xmpDate(values.local, values.offset)
  await exiftool.write(abs, tags as never, ['-overwrite_original'])
}

export function parsePending(value: string | null): Set<SidecarField> {
  return new Set(value ? (JSON.parse(value) as SidecarField[]) : [])
}

export function formatPending(fields: Set<SidecarField>): string | null {
  return fields.size === 0 ? null : JSON.stringify([...fields].sort())
}
