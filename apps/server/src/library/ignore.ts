export const IGNORE_FILE = '.imageryignore'

interface Rule {
  regex: RegExp
  negate: boolean
  dirOnly: boolean
  anchored: boolean
}

export interface IgnoreRules {
  ignores(rel: string, isDir: boolean): boolean
}

function toRegex(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/'
      out += slash ? '(?:.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  // Photo libraries live on Windows and macOS as often as Linux, so names match whatever their case.
  return new RegExp(`^${out}$`, 'i')
}

/** The gitignore syntax people already know: `#` comments, `!` to re-include, a trailing `/` for folders only. */
export function parseIgnore(text: string): IgnoreRules {
  const rules: Rule[] = []
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trimEnd()
    if (line === '' || line.startsWith('#')) continue
    const negate = line.startsWith('!')
    if (negate) line = line.slice(1)
    const dirOnly = line.endsWith('/')
    if (dirOnly) line = line.slice(0, -1)
    const anchored = line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    if (line === '') continue
    rules.push({ regex: toRegex(line), negate, dirOnly, anchored })
  }

  const matches = (path: string, isDir: boolean) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    let ignored = false
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue
      if (rule.regex.test(rule.anchored ? path : name)) ignored = !rule.negate
    }
    return ignored
  }

  return {
    ignores(rel, isDir) {
      if (rules.length === 0) return false
      const parts = rel.split('/')
      // As in git, nothing inside an ignored folder can be brought back by a later rule.
      for (let i = 1; i <= parts.length; i++) {
        if (matches(parts.slice(0, i).join('/'), i < parts.length || isDir)) return true
      }
      return false
    },
  }
}
