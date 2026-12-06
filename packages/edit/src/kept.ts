import { type PhotoEdit, readEdit } from './recipe.ts'

/**
 * How an edit this package drew is kept beside its photo: the file Apple keeps a photo's
 * adjustments in (`IMG_1234.AAE`, a property list), under a format name of its own. The format
 * says who can take the edit up again, and only what drew it can: the iPhone's editor keeps the
 * same dials under `com.porksphere.imagery.edit` and draws them with Core Image, a little
 * differently.
 */
export const KEPT_FORMAT = 'com.porksphere.imagery.edit.server'
export const KEPT_VERSION = '1'

export interface KeptEdit {
  edit: PhotoEdit
  /** Made over another edit, whose picture was all there was to start from: it can't be taken up again, since that picture is not kept. */
  over: boolean
}

function bytes(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function text(base64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)))
}

export function writeKept(kept: KeptEdit, at: Date): string {
  const data = bytes(JSON.stringify({ v: 1, ...kept.edit, over: kept.over }))
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>adjustmentBaseVersion</key>',
    '\t<integer>0</integer>',
    '\t<key>adjustmentData</key>',
    '\t<data>',
    `\t${data}`,
    '\t</data>',
    '\t<key>adjustmentEditorBundleID</key>',
    '\t<string>com.porksphere.imagery</string>',
    '\t<key>adjustmentFormatIdentifier</key>',
    `\t<string>${KEPT_FORMAT}</string>`,
    '\t<key>adjustmentFormatVersion</key>',
    `\t<string>${KEPT_VERSION}</string>`,
    '\t<key>adjustmentTimestamp</key>',
    `\t<date>${at.toISOString().replace(/\.\d+Z$/, 'Z')}</date>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/** The edit an adjustments file holds, where it is one of this package's; null for anyone else's, and for one that can't be read. */
export function readKept(file: string): KeptEdit | null {
  const value = (key: string, tag: string) => new RegExp(`<key>${key}</key>\\s*<${tag}>([\\s\\S]*?)</${tag}>`).exec(file)?.[1]?.trim()
  if (value('adjustmentFormatIdentifier', 'string') !== KEPT_FORMAT || value('adjustmentFormatVersion', 'string') !== KEPT_VERSION) return null
  try {
    const from = JSON.parse(text((value('adjustmentData', 'data') ?? '').replace(/\s+/g, ''))) as Record<string, unknown>
    return { edit: readEdit(from), over: from.over === true }
  } catch {
    return null
  }
}
