import { deleteDatabaseSync, openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite'
import { MIGRATIONS } from './migrations'

/** A photo's shape whichever way round, to know it again on the other side. */
export function dims(width: number | null, height: number | null): string | null {
  if (!width || !height) return null
  return `${Math.min(width, height)}x${Math.max(width, height)}`
}

let db: SQLiteDatabase | null = null

const FILE = 'imagery.db'

/** The database was last used by a build with migrations this one doesn't have. */
export class NewerDatabaseError extends Error {}

export function database(): SQLiteDatabase {
  if (db) return db
  const opened = openDatabaseSync(FILE)
  let version = opened.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
  // An older build knows nothing of what a newer one's migrations made, and would write around it.
  if (version > MIGRATIONS.length) {
    opened.closeSync()
    throw new NewerDatabaseError(`this iPhone's data is from a newer Imagery (${version}; this build knows ${MIGRATIONS.length})`)
  }
  opened.execSync('PRAGMA journal_mode = WAL')
  // Album sharing went in as the twelfth migration after joined links had shipped as the twelfth, so
  // a phone that ran that build is at 12 with joined_link made and album sharing never run, and
  // making joined_link again failed on every launch. It gets album sharing, and joined links stand.
  if (version === 12 && !opened.getAllSync<{ name: string }>('PRAGMA table_info(album)').some((c) => c.name === 'owner')) {
    opened.withTransactionSync(() => {
      opened.execSync(MIGRATIONS[11]!)
      opened.execSync('PRAGMA user_version = 13')
    })
    version = 13
  }
  for (let v = version; v < MIGRATIONS.length; v++) {
    opened.withTransactionSync(() => {
      opened.execSync(MIGRATIONS[v]!)
      opened.execSync(`PRAGMA user_version = ${v + 1}`)
    })
  }
  db = opened
  return opened
}

/** Whether a newer build's data stands where this one's would: nothing may read or write it. */
export function databaseIsNewer(): boolean {
  try {
    database()
    return false
  } catch (error) {
    if (error instanceof NewerDatabaseError) return true
    throw error
  }
}

/** Starts this iPhone's copy over: what it knew of its own library and of the server's goes. */
export function eraseDatabase(): void {
  db?.closeSync()
  db = null
  deleteDatabaseSync(FILE)
}

export function getValue(key: string): string | null {
  return database().getFirstSync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value ?? null
}

export function setValue(key: string, value: string | null): void {
  if (value === null) database().runSync('DELETE FROM kv WHERE key = ?', key)
  else database().runSync('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
}
