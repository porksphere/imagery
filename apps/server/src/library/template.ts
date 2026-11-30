import { extname } from 'node:path'
import { joinRel, sanitizeName } from './paths.ts'

export interface TemplateInput {
  account: string
  /** The local date taken, `YYYY-MM-DDTHH:mm:ss`. */
  local: string
  filename: string
  device?: string | undefined
}

/** Where a received file goes: the template's folders, then the file's own name. */
export function renderTemplate(template: string, input: TemplateInput): { dir: string; name: string } {
  const values: Record<string, string> = {
    account: input.account,
    yyyy: input.local.slice(0, 4),
    mm: input.local.slice(5, 7),
    dd: input.local.slice(8, 10),
    device: sanitizeName(input.device ?? 'Unknown device'),
  }
  const segments = template.split('/')
  const last = segments.pop()
  if (last !== '{filename}') throw new Error('a template ends in {filename}')
  // The account's folder is already a valid path, and may be several segments deep.
  const dir = segments
    .map((seg) =>
      seg === '{account}'
        ? input.account
        : sanitizeName(seg.replace(/\{(\w+)\}/g, (_, token: string) => values[token] ?? `{${token}}`), '_'),
    )
    .filter((seg) => seg !== '')
  return { dir: joinRel(...dir), name: sanitizeName(input.filename) }
}

/** `IMG_1234.HEIC` with suffix 2 is `IMG_1234 (2).HEIC`. */
export function withSuffix(name: string, n: number): string {
  if (n <= 1) return name
  const ext = extname(name)
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`
}
