import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite'

/**
 * The phone's own database (docs/ARCHITECTURE.md → Device tables): what the photo library holds and
 * how far each item is through backup, and a copy of what the server holds, written only by the
 * feed. "Backed up" is the two joined on the original's checksum.
 *
 * Only ever appended to: a phone's `user_version` is how many of these it has run, so one put in
 * ahead of a shipped one is skipped there, and the shipped one runs a second time.
 */
const MIGRATIONS: string[] = [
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
  // The timeline as a view (docs/ARCHITECTURE.md: the grid reads a versioned view, timeline_v1):
  // the phone's photos, read from PhotoKit's change history rather than the whole library each
  // time, and the server's that aren't on the phone, matched on the original's checksum or, before
  // the phone has hashed it, on the second it was taken and its shape. Both copies are read again
  // in full once, to fill the new columns.
  `ALTER TABLE local_asset ADD COLUMN width INTEGER;
   ALTER TABLE local_asset ADD COLUMN height INTEGER;
   ALTER TABLE local_asset ADD COLUMN live INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE local_asset ADD COLUMN screenshot INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE local_asset ADD COLUMN duration_ms INTEGER;
   ALTER TABLE local_asset ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE local_asset ADD COLUMN shot_sec INTEGER;
   ALTER TABLE local_asset ADD COLUMN dims TEXT;
   CREATE INDEX local_asset_created ON local_asset (created);
   CREATE INDEX local_asset_shot ON local_asset (shot_sec);
   ALTER TABLE remote_asset ADD COLUMN taken_ms INTEGER;
   ALTER TABLE remote_asset ADD COLUMN shot_sec INTEGER;
   ALTER TABLE remote_asset ADD COLUMN dims TEXT;
   DELETE FROM remote_asset;
   DELETE FROM remote_checksum;
   DELETE FROM kv WHERE key IN ('feed.cursor', 'device.token');
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash
     FROM remote_asset r
     WHERE r.deleted_at IS NULL AND r.archived = 0
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // Photos chosen to back up by hand, which go up with automatic backup off too.
  `ALTER TABLE local_asset ADD COLUMN requested INTEGER NOT NULL DEFAULT 0;`,
  // Whether a photo on the phone is safely on the server (its original's checksum is a server
  // photo's that isn't in the server's trash), for the menus that back up and free up space.
  `DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1
     FROM remote_asset r
     WHERE r.deleted_at IS NULL AND r.archived = 0
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // The server's albums, as its feed sends them, and the photos added to one before they were on
  // the server, which join it there once their backup lands.
  `CREATE TABLE album (id TEXT PRIMARY KEY, name TEXT NOT NULL, cover_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE album_asset (album_id TEXT NOT NULL, asset_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY (album_id, asset_id));
   CREATE INDEX album_asset_asset ON album_asset (asset_id);
   CREATE TABLE album_pending (album_id TEXT NOT NULL, local_id TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (album_id, local_id));`,
  // Archived photos leave the Library and stay in their albums, as in Google Photos: the view says
  // which are, rather than leaving them out. A photo on the phone is archived when its server copy
  // is, or when it was archived here before its backup landed (archive_pending).
  `CREATE TABLE archive_pending (local_id TEXT PRIMARY KEY, added_at INTEGER NOT NULL);
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // Where each photo was taken, for the map. Both copies are read again whole to fill it in: the
  // photo library from the start of its history, the server's feed from the start.
  `ALTER TABLE local_asset ADD COLUMN lat REAL;
   ALTER TABLE local_asset ADD COLUMN lon REAL;
   ALTER TABLE remote_asset ADD COLUMN lat REAL;
   ALTER TABLE remote_asset ADD COLUMN lon REAL;
   DELETE FROM kv WHERE key IN ('device.token', 'feed.cursor');
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived,
       l.lat AS lat, l.lon AS lon
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived, r.lat, r.lon
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);
   CREATE INDEX local_asset_place ON local_asset (lat, lon) WHERE lat IS NOT NULL;`,
  // What search reads: the server's place and camera for each photo, and one folded text of its
  // file's name, description, camera and place. A photo on the phone takes its server copy's. The
  // feed is read again whole to fill them in.
  `ALTER TABLE remote_asset ADD COLUMN place_city TEXT;
   ALTER TABLE remote_asset ADD COLUMN place_region TEXT;
   ALTER TABLE remote_asset ADD COLUMN place_country TEXT;
   ALTER TABLE remote_asset ADD COLUMN camera TEXT;
   ALTER TABLE remote_asset ADD COLUMN search_text TEXT;
   DELETE FROM kv WHERE key = 'feed.cursor';
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived,
       l.lat AS lat, l.lon AS lon,
       (SELECT r.search_text FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
        WHERE c.checksum = l.checksum AND r.deleted_at IS NULL LIMIT 1) AS search_text
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived, r.lat, r.lon, r.search_text
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // Phone photos named on the phone, from the same published list the server names its photos by,
  // so a phone with no server finds its photos by place too. The view carries each photo's place
  // and its wall-clock time taken, which search reads its months and years from, as the server's
  // search does: the server's own for its photos, the phone's clock for the phone's.
  `ALTER TABLE local_asset ADD COLUMN place_city TEXT;
   ALTER TABLE local_asset ADD COLUMN place_area TEXT;
   ALTER TABLE local_asset ADD COLUMN place_region TEXT;
   ALTER TABLE local_asset ADD COLUMN place_country TEXT;
   ALTER TABLE local_asset ADD COLUMN search_text TEXT;
   ALTER TABLE remote_asset ADD COLUMN place_area TEXT;
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived,
       l.lat AS lat, l.lon AS lon,
       coalesce((SELECT r.search_text FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                 WHERE c.checksum = l.checksum AND r.deleted_at IS NULL LIMIT 1), l.search_text) AS search_text,
       l.place_city AS place_city, l.place_area AS place_area, l.place_region AS place_region, l.place_country AS place_country,
       strftime('%Y-%m-%dT%H:%M:%S', l.created / 1000, 'unixepoch', 'localtime') AS taken_local
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived, r.lat, r.lon, r.search_text,
       r.place_city, r.place_area, r.place_region, r.place_country, r.taken_local
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // A photo someone added to a shared album by its link is the server's but kept out of Photos, as
  // the server keeps it (docs/LIBRARY.md → Contributions): the view says so, and every place but an
  // album leaves it out. The feed is read again from the start to learn it for photos already here.
  `ALTER TABLE remote_asset ADD COLUMN album_only INTEGER NOT NULL DEFAULT 0;
   DELETE FROM kv WHERE key = 'feed.cursor';
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived,
       l.lat AS lat, l.lon AS lon,
       coalesce((SELECT r.search_text FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                 WHERE c.checksum = l.checksum AND r.deleted_at IS NULL LIMIT 1), l.search_text) AS search_text,
       l.place_city AS place_city, l.place_area AS place_area, l.place_region AS place_region, l.place_country AS place_country,
       strftime('%Y-%m-%dT%H:%M:%S', l.created / 1000, 'unixepoch', 'localtime') AS taken_local,
       0 AS album_only
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived, r.lat, r.lon, r.search_text,
       r.place_city, r.place_area, r.place_region, r.place_country, r.taken_local, r.album_only
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims);`,
  // Albums shared between accounts on the server (docs/SHARING.md → On one server): whose an album
  // is and what this account may do in it, who it is shared with, and who added each photo. Someone
  // else's photo is never this iPhone's backup, so it pairs with no photo here: one taken at the same
  // moment or with the same original stays theirs, and the phone never counts it as backed up.
  `ALTER TABLE remote_asset ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE album ADD COLUMN owner TEXT;
   ALTER TABLE album ADD COLUMN access TEXT;
   ALTER TABLE album ADD COLUMN people TEXT;
   ALTER TABLE album_asset ADD COLUMN added_by TEXT;
   DELETE FROM kv WHERE key = 'feed.cursor';
   DROP VIEW timeline_v1;
   CREATE VIEW timeline_v1 AS
     SELECT 'ph://' || l.id AS id, l.created AS sort, 0 AS remote, l.favorite AS favorite, l.video AS video,
       l.live AS live, l.screenshot AS screenshot, l.duration_ms AS duration_ms, l.width AS width,
       l.height AS height, NULL AS thumbhash,
       EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
               WHERE c.checksum = l.checksum AND r.deleted_at IS NULL) AS backed,
       (EXISTS (SELECT 1 FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                WHERE c.checksum = l.checksum AND r.deleted_at IS NULL AND r.archived = 1)
        OR EXISTS (SELECT 1 FROM archive_pending p WHERE p.local_id = l.id)) AS archived,
       l.lat AS lat, l.lon AS lon,
       coalesce((SELECT r.search_text FROM remote_checksum c JOIN remote_asset r ON r.id = c.asset_id
                 WHERE c.checksum = l.checksum AND r.deleted_at IS NULL LIMIT 1), l.search_text) AS search_text,
       l.place_city AS place_city, l.place_area AS place_area, l.place_region AS place_region, l.place_country AS place_country,
       strftime('%Y-%m-%dT%H:%M:%S', l.created / 1000, 'unixepoch', 'localtime') AS taken_local,
       0 AS album_only
     FROM local_asset l
     UNION ALL
     SELECT 'imagery://' || r.id || '?v=' || r.updated_at, r.taken_ms, 1, r.favorite, r.kind = 'video',
       r.kind = 'live', 0, r.duration_ms, r.width, r.height, r.thumbhash, 1, r.archived, r.lat, r.lon, r.search_text,
       r.place_city, r.place_area, r.place_region, r.place_country, r.taken_local, r.album_only
     FROM remote_asset r
     WHERE r.deleted_at IS NULL
       AND (r.shared = 1 OR (
         NOT EXISTS (SELECT 1 FROM remote_checksum c JOIN local_asset l ON l.checksum = c.checksum WHERE c.asset_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM local_asset l WHERE l.shot_sec BETWEEN r.shot_sec - 1 AND r.shot_sec + 1 AND l.dims = r.dims)));`,
  // Links to other people's albums opened on this iPhone, with or without a server of its own: the
  // album is read from the link's server each time, as a guest, so only what the link needs is kept.
  `CREATE TABLE joined_link (
     base TEXT NOT NULL,
     token TEXT NOT NULL PRIMARY KEY,
     name TEXT,
     owner TEXT,
     count INTEGER,
     cover TEXT,
     access TEXT,
     guest_token TEXT,
     guest_name TEXT,
     unlock TEXT,
     state TEXT NOT NULL DEFAULT 'open',
     added_at INTEGER NOT NULL
   );`,
  // Partner sharing: a whole library someone on the server shares with this account, or this
  // account's shared with someone. The feed is read again from the start to learn whose library
  // each of the server's photos is in.
  `ALTER TABLE remote_asset ADD COLUMN library_id TEXT;
   ALTER TABLE remote_asset ADD COLUMN partner INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX remote_asset_partner ON remote_asset (library_id) WHERE partner = 1;
   CREATE TABLE partner (
     id TEXT PRIMARY KEY,
     library TEXT NOT NULL,
     library_id TEXT NOT NULL,
     person TEXT NOT NULL,
     since TEXT,
     in_photos INTEGER NOT NULL
   );
   DELETE FROM kv WHERE key = 'feed.cursor';`,
  // Albums people on other servers want to share, waiting for an answer.
  `CREATE TABLE invite (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, access TEXT NOT NULL, created_at INTEGER NOT NULL);`,
  // The server an invitation came from, which an admin can block from it.
  `ALTER TABLE invite ADD COLUMN server TEXT;`,
  // Photos the account added to an album on another server that the server refused, and why.
  `ALTER TABLE album ADD COLUMN refused TEXT;`,
  // A whole library someone on another server wants to share, and the account's own shared with
  // someone there who hasn't accepted it yet.
  `ALTER TABLE invite ADD COLUMN kind TEXT;
   ALTER TABLE partner ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;`,
  // A photo and its edit (docs/LIBRARY.md): which photos are edited, here and on the server, and
  // which edit of each the server was last sent from this iPhone (edit_mark, as of edit_checked).
  // Both copies are read again in full once to learn it.
  `ALTER TABLE local_asset ADD COLUMN edited INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE local_asset ADD COLUMN edit_mark TEXT;
   ALTER TABLE local_asset ADD COLUMN edit_checked INTEGER;
   ALTER TABLE remote_asset ADD COLUMN edited INTEGER NOT NULL DEFAULT 0;
   DELETE FROM kv WHERE key IN ('feed.cursor', 'device.token');`,
]

/** A photo's shape whichever way round, to know it again on the other side. */
export function dims(width: number | null, height: number | null): string | null {
  if (!width || !height) return null
  return `${Math.min(width, height)}x${Math.max(width, height)}`
}

let db: SQLiteDatabase | null = null

export function database(): SQLiteDatabase {
  if (db) return db
  const opened = openDatabaseSync('imagery.db')
  opened.execSync('PRAGMA journal_mode = WAL')
  let version = opened.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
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

export function getValue(key: string): string | null {
  return database().getFirstSync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value ?? null
}

export function setValue(key: string, value: string | null): void {
  if (value === null) database().runSync('DELETE FROM kv WHERE key = ?', key)
  else database().runSync('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
}
