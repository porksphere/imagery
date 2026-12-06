import { writeFileSync } from 'node:fs'
import { vectors } from './vectors.ts'

writeFileSync(new URL('../vectors.json', import.meta.url), `${JSON.stringify(vectors(), null, 1)}\n`)
