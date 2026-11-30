import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite'

/**
 * The phone's own database (docs/ARCHITECTURE.md → Device tables): what the photo library holds and
 * how far each item is through backup, and a copy of what the server holds, written only by the
 * feed. "Backed up" is the two joined on the original's checksum.
 */
const MIGRATIONS = [
  `CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE local_asset (
     id TEXT PRIMARY KEY,
     modified INTEGER NOT NULL,
     created INTEGER,
     video INTEGER NOT NULL DEFAULT 0,
     checksum TEXT,
     state TEXT NOT NULL DEFAULT 'pending',
     error TEXT,
     attempts INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX local_asset_checksum ON local_asset (checksum);
   CREATE INDEX local_asset_state ON local_asset (state, created);
   CREATE TABLE remote_asset (
     id TEXT PRIMARY KEY,
     checksum TEXT NOT NULL,
     kind TEXT NOT NULL,
     taken_local TEXT NOT NULL,
     width INTEGER,
     height INTEGER,
     duration_ms INTEGER,
     thumbhash TEXT,
     favorite INTEGER NOT NULL,
     archived INTEGER NOT NULL,
     deleted_at INTEGER,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE remote_checksum (checksum TEXT PRIMARY KEY, asset_id TEXT NOT NULL);
   CREATE INDEX remote_checksum_asset ON remote_checksum (asset_id);`,
  // Where on the clock a photo only on the server was taken, to place it among the phone's.
  `ALTER TABLE remote_asset ADD COLUMN taken_offset INTEGER;`,
]

let db: SQLiteDatabase | null = null

export function database(): SQLiteDatabase {
  if (db) return db
  const opened = openDatabaseSync('imagery.db')
  opened.execSync('PRAGMA journal_mode = WAL')
  const version = opened.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
  for (let v = version; v < MIGRATIONS.length; v++) {
    opened.withTransactionSync(() => {
      opened.execSync(MIGRATIONS[v]!)
      opened.execSync(`PRAGMA user_version = ${v + 1}`)
    })
  }
  db = opened
  return opened
}

export function getValue(key: string): string | null {
  return database().getFirstSync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value ?? null
}

export function setValue(key: string, value: string | null): void {
  if (value === null) database().runSync('DELETE FROM kv WHERE key = ?', key)
  else database().runSync('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
}
