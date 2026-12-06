import Database from 'better-sqlite3'

export type Db = Database.Database

/**
 * Only ever appended to: `user_version` is how many of these a database has run, so one changed or
 * put in ahead of another leaves every database that ran the old ones wrong, with nothing to say so.
 * db.test.ts holds each one's hash and fails when a shipped one moves.
 */
export const migrations: string[] = [
  `
  CREATE TABLE user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE session (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    device_name TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );

  -- A library is the folder an account's photos live under, relative to the root.
  CREATE TABLE library (
    id TEXT PRIMARY KEY,
    owner_id TEXT REFERENCES user(id) ON DELETE SET NULL,
    folder TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE asset (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES library(id),
    kind TEXT NOT NULL,
    checksum TEXT NOT NULL,
    mime TEXT NOT NULL,
    taken_local TEXT NOT NULL,
    taken_offset INTEGER,
    taken_precision TEXT NOT NULL,
    date_source TEXT NOT NULL,
    hint_taken_at INTEGER,
    hint_taken_offset INTEGER,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    lat REAL,
    lon REAL,
    thumbhash TEXT,
    description TEXT,
    rating INTEGER,
    favorite INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    -- Not shown anywhere until its metadata has been read once.
    ready INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,
    deleted_reason TEXT,
    missing_since INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX asset_timeline ON asset (library_id, taken_local) WHERE deleted_at IS NULL AND ready = 1;
  CREATE INDEX asset_checksum ON asset (checksum);
  CREATE INDEX asset_missing ON asset (missing_since) WHERE missing_since IS NOT NULL;

  CREATE TABLE asset_file (
    id INTEGER PRIMARY KEY,
    asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    dir TEXT NOT NULL,
    file_id TEXT,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    checksum TEXT
  );
  CREATE INDEX asset_file_asset ON asset_file (asset_id);
  CREATE INDEX asset_file_dir ON asset_file (dir);
  CREATE INDEX asset_file_file_id ON asset_file (file_id);
  CREATE INDEX asset_file_checksum ON asset_file (checksum);

  CREATE TABLE asset_version (
    asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
    checksum TEXT NOT NULL,
    seen_at INTEGER NOT NULL,
    PRIMARY KEY (asset_id, checksum)
  );
  CREATE INDEX asset_version_checksum ON asset_version (checksum);

  CREATE TABLE derivative (
    asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    source_checksum TEXT NOT NULL,
    PRIMARY KEY (asset_id, kind)
  );

  CREATE TABLE tombstone (
    library_id TEXT NOT NULL,
    checksum TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (library_id, checksum)
  );

  -- Every server write goes through one connection, so seq order is commit order and the feed has no gaps.
  CREATE TABLE change_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX change_log_library ON change_log (library_id, seq);

  CREATE TABLE job (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    state TEXT NOT NULL,
    -- Bumped by every enqueue, so a job asked for again while it runs is run again.
    generation INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    run_after INTEGER NOT NULL,
    error TEXT,
    UNIQUE (kind, asset_id)
  );
  CREATE INDEX job_queue ON job (state, run_after);

  CREATE TABLE upload (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    library_id TEXT NOT NULL REFERENCES library(id),
    request TEXT NOT NULL,
    part_size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE upload_part (
    upload_id TEXT NOT NULL REFERENCES upload(id) ON DELETE CASCADE,
    file_index INTEGER NOT NULL,
    part_index INTEGER NOT NULL,
    PRIMARY KEY (upload_id, file_index, part_index)
  );

  CREATE TABLE state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  -- Fields changed from Imagery whose sidecar write hasn't happened yet: until it has, the sidecar on
  -- disk is older than the database, and a metadata read mustn't take those fields from it.
  ALTER TABLE asset ADD COLUMN sidecar_pending TEXT;

  CREATE TABLE op_log (
    op_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    applied_at INTEGER NOT NULL
  );
  `,
  `
  -- Imagery's own albums (docs/LIBRARY.md). Each is also a readable file under .imagery/albums,
  -- written by the album job; its file column is where it was last written, from the root.
  CREATE TABLE album (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES library(id),
    name TEXT NOT NULL,
    cover_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- Deleted in Imagery: kept until its file is gone too.
    deleted_at INTEGER,
    file TEXT
  );
  CREATE INDEX album_library ON album (library_id) WHERE deleted_at IS NULL;

  CREATE TABLE album_asset (
    album_id TEXT NOT NULL REFERENCES album(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
    added_by TEXT,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (album_id, asset_id)
  );
  CREATE INDEX album_asset_asset ON album_asset (asset_id);

  -- A photo gone for good leaves its albums. The asset row is already gone when its cascade gets
  -- here, which is what tells this from a photo taken out of an album by hand (ops.ts does those).
  -- The album changes, so the feed tells devices and its file is written again.
  CREATE TRIGGER album_asset_gone AFTER DELETE ON album_asset
  WHEN NOT EXISTS (SELECT 1 FROM asset WHERE id = OLD.asset_id)
    AND EXISTS (SELECT 1 FROM album WHERE id = OLD.album_id AND deleted_at IS NULL)
  BEGIN
    UPDATE album SET updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = OLD.album_id;
    INSERT INTO change_log (library_id, entity, entity_id, op, at)
      SELECT library_id, 'album', id, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM album WHERE id = OLD.album_id;
    INSERT OR IGNORE INTO job (kind, asset_id, state, generation, attempts, run_after) VALUES ('album', OLD.album_id, 'queued', 0, 0, 0);
    UPDATE job SET generation = generation + 1, state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END
      WHERE kind = 'album' AND asset_id = OLD.album_id;
  END;

  -- A photo in an album moved (by hand, or into the trash and back): its albums' files list it by
  -- path, so they are written again.
  CREATE TRIGGER album_member_moved AFTER UPDATE OF path ON asset_file
  WHEN NEW.role = 'original' AND OLD.path != NEW.path
  BEGIN
    INSERT OR IGNORE INTO job (kind, asset_id, state, generation, attempts, run_after)
      SELECT 'album', album_id, 'queued', 0, 0, 0 FROM album_asset WHERE asset_id = NEW.asset_id;
    UPDATE job SET generation = generation + 1, state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END
      WHERE kind = 'album' AND asset_id IN (SELECT album_id FROM album_asset WHERE asset_id = NEW.asset_id);
  END;
  `,
  `
  -- What a search reads, written by the metadata job: the camera ('' once read and none), and the
  -- place named from the coordinates (country '' once named and none).
  ALTER TABLE asset ADD COLUMN camera TEXT;
  ALTER TABLE asset ADD COLUMN place_city TEXT;
  ALTER TABLE asset ADD COLUMN place_region TEXT;
  ALTER TABLE asset ADD COLUMN place_country TEXT;
  `,
  `
  -- The part of a city a photo was taken in, from the same list of places ("Shibuya" in Tokyo).
  ALTER TABLE asset ADD COLUMN place_area TEXT;
  `,
  `
  -- An album made for a link to a few photos: not among the account's albums, not in the feed, and
  -- not written to the folder, since without its link it is nothing (docs/SHARING.md).
  ALTER TABLE album ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;

  -- Who may see an album, or see it and add to it: anyone holding a link's secret, or (later) a
  -- person on this server. Kept once revoked, so what guests added still says who added it.
  CREATE TABLE share_grant (
    id TEXT PRIMARY KEY,
    album_id TEXT NOT NULL REFERENCES album(id) ON DELETE CASCADE,
    -- A link's secret, kept as it is: its owner copies the link again whenever they like.
    token TEXT UNIQUE,
    user_id TEXT REFERENCES user(id) ON DELETE CASCADE,
    access TEXT NOT NULL CHECK (access IN ('view', 'add')),
    allow_download INTEGER NOT NULL DEFAULT 1,
    show_location INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    expires_at INTEGER,
    created_by TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER,
    CHECK ((token IS NULL) != (user_id IS NULL))
  );
  CREATE INDEX share_grant_album ON share_grant (album_id);

  -- Someone with no account who gave a name to add photos through a link.
  CREATE TABLE guest (
    id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL REFERENCES share_grant(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );

  ALTER TABLE album_asset ADD COLUMN added_by_guest TEXT REFERENCES guest(id) ON DELETE SET NULL;
  ALTER TABLE upload ADD COLUMN guest_id TEXT REFERENCES guest(id) ON DELETE CASCADE;
  `,
  `
  -- A photo whose original is in its account's Contributions folder was added to a shared album by
  -- someone else: it shows in its albums, not in Photos, the map or a search (docs/LIBRARY.md).
  -- Worked out from where the file is, so the folder says it after a rebuild, and moving the file
  -- out of Contributions by hand brings the photo into Photos.
  ALTER TABLE asset ADD COLUMN album_only INTEGER NOT NULL DEFAULT 0;

  CREATE TRIGGER asset_album_only_added AFTER INSERT ON asset_file WHEN NEW.role = 'original'
  BEGIN
    UPDATE asset SET album_only = coalesce((
      SELECT lower(substr(NEW.path, 1, length(l.folder) + 15)) = lower(l.folder || '/Contributions/')
      FROM library l WHERE l.id = asset.library_id), 0)
    WHERE id = NEW.asset_id;
  END;

  CREATE TRIGGER asset_album_only_moved AFTER UPDATE OF path ON asset_file WHEN NEW.role = 'original'
  BEGIN
    UPDATE asset SET album_only = coalesce((
      SELECT lower(substr(NEW.path, 1, length(l.folder) + 15)) = lower(l.folder || '/Contributions/')
      FROM library l WHERE l.id = asset.library_id), 0)
    WHERE id = NEW.asset_id;
  END;

  UPDATE asset SET album_only = 1 WHERE EXISTS (
    SELECT 1 FROM asset_file f JOIN library l ON l.id = asset.library_id
    WHERE f.asset_id = asset.id AND f.role = 'original'
      AND lower(substr(f.path, 1, length(l.folder) + 15)) = lower(l.folder || '/Contributions/'));
  `,
  `
  -- Each guest has a folder of their own under the album's in Contributions, named for them and
  -- made unique among the album's guests ("Sam", "Sam (2)"), as their name is. Who added a photo is
  -- kept by name beside the guest, so a database rebuilt from the folder still says it.
  ALTER TABLE guest ADD COLUMN folder TEXT;
  ALTER TABLE album_asset ADD COLUMN added_by_name TEXT;
  UPDATE album_asset SET added_by_name = (SELECT name FROM guest WHERE guest.id = album_asset.added_by_guest)
  WHERE added_by_guest IS NOT NULL;
  `,
  `
  -- An album shared with an account on this server: one grant per person, deleted (not revoked) when
  -- it ends, since what they added leaves with them.
  CREATE UNIQUE INDEX share_grant_person ON share_grant (album_id, user_id) WHERE user_id IS NOT NULL;
  CREATE INDEX share_grant_user ON share_grant (user_id) WHERE user_id IS NOT NULL;

  -- Someone an album file names whose account isn't on this server yet: a database rebuilt from the
  -- folder makes accounts after it reads the albums. The grant is made when the account is.
  CREATE TABLE album_person_pending (
    album_id TEXT NOT NULL REFERENCES album(id) ON DELETE CASCADE,
    folder TEXT NOT NULL COLLATE NOCASE,
    access TEXT NOT NULL CHECK (access IN ('view', 'add')),
    -- The photos the file lists from that account's folder, as JSON paths, found once it is scanned.
    photos TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (album_id, folder)
  );

  -- A photo gone for good leaves its albums, and everyone the album is shared with hears of both.
  DROP TRIGGER album_asset_gone;
  CREATE TRIGGER album_asset_gone AFTER DELETE ON album_asset
  WHEN NOT EXISTS (SELECT 1 FROM asset WHERE id = OLD.asset_id)
    AND EXISTS (SELECT 1 FROM album WHERE id = OLD.album_id AND deleted_at IS NULL)
  BEGIN
    UPDATE album SET updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = OLD.album_id;
    INSERT INTO change_log (library_id, entity, entity_id, op, at)
      SELECT lib, 'album', OLD.album_id, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM (
        SELECT library_id AS lib FROM album WHERE id = OLD.album_id
        UNION SELECT l.id FROM share_grant g JOIN library l ON l.owner_id = g.user_id WHERE g.album_id = OLD.album_id AND g.token IS NULL);
    INSERT INTO change_log (library_id, entity, entity_id, op, at)
      SELECT lib, 'asset', OLD.asset_id, 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM (
        SELECT library_id AS lib FROM album WHERE id = OLD.album_id
        UNION SELECT l.id FROM share_grant g JOIN library l ON l.owner_id = g.user_id WHERE g.album_id = OLD.album_id AND g.token IS NULL);
    INSERT OR IGNORE INTO job (kind, asset_id, state, generation, attempts, run_after) VALUES ('album', OLD.album_id, 'queued', 0, 0, 0);
    UPDATE job SET generation = generation + 1, state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END
      WHERE kind = 'album' AND asset_id = OLD.album_id;
  END;
  `,
  `
  -- Partner sharing (docs/SHARING.md → Partners): an account's whole library shown to someone on this
  -- server. It shows the library's own photos, never its archive, its trash or what guests added.
  CREATE TABLE partner (
    library_id TEXT NOT NULL REFERENCES library(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    -- Only photos taken on or after this day (a photo's own wall-clock date), or all of them.
    since TEXT,
    -- The partner's choice, not the sharer's: these photos in their Photos, or in a view of their own.
    in_photos INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (library_id, user_id)
  );
  CREATE INDEX partner_user ON partner (user_id);
  `,
  `
  -- Sharing between servers (docs/SHARING.md → Between servers). Someone on another server, as their
  -- domain's .well-known answered for them: every request to or from them goes to, or is signed by,
  -- their server, and is refused if that server's library has changed.
  CREATE TABLE remote_person (
    id TEXT PRIMARY KEY,
    address TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    server TEXT NOT NULL,
    instance TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- An album here shared with someone on another server, invited until their server accepts it.
  -- Their server reads the album through a feed of its own, kept in change_log as 'fed:<id>'.
  CREATE TABLE remote_grant (
    id TEXT PRIMARY KEY,
    album_id TEXT NOT NULL REFERENCES album(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES remote_person(id),
    access TEXT NOT NULL CHECK (access IN ('view', 'add')),
    accepted_at INTEGER,
    created_by TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE (album_id, person_id)
  );

  -- An album on another server shared with an account here: an invitation until they accept it,
  -- then read from its server's feed for the grant, from the cursor.
  CREATE TABLE remote_share (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES remote_person(id),
    grant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('view', 'add')),
    -- The album as its server last sent it, its photos by that server's ids.
    album TEXT,
    accepted_at INTEGER,
    cursor TEXT NOT NULL DEFAULT '0',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (owner_id, grant_id)
  );
  CREATE INDEX remote_share_user ON remote_share (user_id);

  -- A photo in a remote_share, as its server sent it, under an id of this server's own.
  CREATE TABLE remote_asset (
    id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL REFERENCES remote_share(id) ON DELETE CASCADE,
    origin_id TEXT NOT NULL,
    data TEXT NOT NULL,
    UNIQUE (share_id, origin_id)
  );

  -- What an account here said about someone on another server: their later albums arrive accepted,
  -- or never arrive.
  CREATE TABLE remote_contact (
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES remote_person(id),
    state TEXT NOT NULL CHECK (state IN ('accepted', 'blocked')),
    PRIMARY KEY (user_id, person_id)
  );

  -- Requests to other servers not yet answered, sent by the 'deliver' job and tried again later.
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY,
    server TEXT NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    body TEXT,
    -- A remote_share to pull once the request has been answered.
    then_pull TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  -- A photo gone for good leaves its albums, and everyone the album is shared with hears of both,
  -- on this server and on others.
  DROP TRIGGER album_asset_gone;
  CREATE TRIGGER album_asset_gone AFTER DELETE ON album_asset
  WHEN NOT EXISTS (SELECT 1 FROM asset WHERE id = OLD.asset_id)
    AND EXISTS (SELECT 1 FROM album WHERE id = OLD.album_id AND deleted_at IS NULL)
  BEGIN
    UPDATE album SET updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = OLD.album_id;
    INSERT INTO change_log (library_id, entity, entity_id, op, at)
      SELECT lib, 'album', OLD.album_id, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM (
        SELECT library_id AS lib FROM album WHERE id = OLD.album_id
        UNION SELECT l.id FROM share_grant g JOIN library l ON l.owner_id = g.user_id WHERE g.album_id = OLD.album_id AND g.token IS NULL
        UNION SELECT 'fed:' || r.id FROM remote_grant r WHERE r.album_id = OLD.album_id AND r.accepted_at IS NOT NULL);
    INSERT INTO change_log (library_id, entity, entity_id, op, at)
      SELECT lib, 'asset', OLD.asset_id, 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM (
        SELECT library_id AS lib FROM album WHERE id = OLD.album_id
        UNION SELECT l.id FROM share_grant g JOIN library l ON l.owner_id = g.user_id WHERE g.album_id = OLD.album_id AND g.token IS NULL
        UNION SELECT 'fed:' || r.id FROM remote_grant r WHERE r.album_id = OLD.album_id AND r.accepted_at IS NOT NULL);
    INSERT OR IGNORE INTO job (kind, asset_id, state, generation, attempts, run_after)
      SELECT 'ping', r.id, 'queued', 0, 0, 0 FROM remote_grant r WHERE r.album_id = OLD.album_id AND r.accepted_at IS NOT NULL;
    INSERT OR IGNORE INTO job (kind, asset_id, state, generation, attempts, run_after) VALUES ('album', OLD.album_id, 'queued', 0, 0, 0);
    UPDATE job SET generation = generation + 1, state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END
      WHERE kind = 'album' AND asset_id = OLD.album_id;
  END;
  `,
  `
  -- Someone on another server adding to an album here through their grant, as a guest adds through
  -- a link: their uploads, and the photos they added.
  ALTER TABLE upload ADD COLUMN remote_person_id TEXT REFERENCES remote_person(id);
  ALTER TABLE album_asset ADD COLUMN added_by_remote TEXT REFERENCES remote_person(id);

  -- A photo of an account here that it added to an album on another server: sent there by the
  -- 'contribute' job, and known by that server's id for it once it has it.
  CREATE TABLE remote_contribution (
    share_id TEXT NOT NULL REFERENCES remote_share(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    origin_id TEXT,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (share_id, asset_id)
  );
  `,
  `
  -- The folder's record of sharing between servers, written by jobs after the change commits: an
  -- album's file names the people on other servers it is shared with ('album'), and an account's
  -- file its albums from other servers, what it added to them, and whom it accepted or blocked
  -- ('remote'). Triggers, since every path that changes these rows must be followed.
  CREATE TRIGGER remote_grant_added AFTER INSERT ON remote_grant BEGIN ${queueFromTrigger('album', 'SELECT NEW.album_id AS id')} END;
  CREATE TRIGGER remote_grant_changed AFTER UPDATE OF access, accepted_at ON remote_grant
  BEGIN ${queueFromTrigger('album', 'SELECT NEW.album_id AS id')} END;
  CREATE TRIGGER remote_grant_gone AFTER DELETE ON remote_grant BEGIN ${queueFromTrigger('album', 'SELECT OLD.album_id AS id')} END;

  CREATE TRIGGER remote_share_added AFTER INSERT ON remote_share
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = NEW.user_id')} END;
  CREATE TRIGGER remote_share_changed AFTER UPDATE OF name, access, accepted_at ON remote_share
  WHEN OLD.name IS NOT NEW.name OR OLD.access IS NOT NEW.access OR OLD.accepted_at IS NOT NEW.accepted_at
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = NEW.user_id')} END;
  CREATE TRIGGER remote_share_gone AFTER DELETE ON remote_share
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = OLD.user_id')} END;

  CREATE TRIGGER remote_contribution_added AFTER INSERT ON remote_contribution
  BEGIN ${queueFromTrigger('remote', 'SELECT l.id FROM library l JOIN remote_share s ON s.user_id = l.owner_id WHERE s.id = NEW.share_id')} END;
  CREATE TRIGGER remote_contribution_changed AFTER UPDATE OF origin_id ON remote_contribution
  BEGIN ${queueFromTrigger('remote', 'SELECT l.id FROM library l JOIN remote_share s ON s.user_id = l.owner_id WHERE s.id = NEW.share_id')} END;
  CREATE TRIGGER remote_contribution_gone AFTER DELETE ON remote_contribution
  BEGIN ${queueFromTrigger('remote', 'SELECT l.id FROM library l JOIN remote_share s ON s.user_id = l.owner_id WHERE s.id = OLD.share_id')} END;

  CREATE TRIGGER remote_contact_added AFTER INSERT ON remote_contact
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = NEW.user_id')} END;
  CREATE TRIGGER remote_contact_changed AFTER UPDATE OF state ON remote_contact
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = NEW.user_id')} END;
  CREATE TRIGGER remote_contact_gone AFTER DELETE ON remote_contact
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = OLD.user_id')} END;
  `,
  `
  -- Servers an admin blocked, by host name: a block covers the host's subdomains too.
  CREATE TABLE blocked_server (
    host TEXT PRIMARY KEY,
    blocked_at INTEGER NOT NULL
  );
  `,
  `
  -- A photo an account here added to an album on another server that the server refused for good,
  -- and why, said on the album until the account dismisses it. Not in the folder: it is a notice.
  CREATE TABLE remote_refusal (
    share_id TEXT NOT NULL REFERENCES remote_share(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (share_id, asset_id)
  );
  `,
  `
  -- Partner sharing between servers (docs/SHARING.md → Partners between servers). A library here
  -- shared whole with someone on another server, invited until their server accepts it, then read
  -- through a feed of its own as an album's grant is, 'fed:<id>'.
  CREATE TABLE remote_partner (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES library(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES remote_person(id),
    since TEXT,
    accepted_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE (library_id, person_id)
  );
  CREATE TRIGGER remote_partner_added AFTER INSERT ON remote_partner BEGIN ${queueFromTrigger('partners', 'SELECT NEW.library_id AS id')} END;
  CREATE TRIGGER remote_partner_changed AFTER UPDATE OF since, accepted_at ON remote_partner
  BEGIN ${queueFromTrigger('partners', 'SELECT NEW.library_id AS id')} END;
  CREATE TRIGGER remote_partner_gone AFTER DELETE ON remote_partner BEGIN ${queueFromTrigger('partners', 'SELECT OLD.library_id AS id')} END;

  -- A library on another server shared with an account here is a share as an album is, its photos
  -- read and kept the same way; the account chooses whether they are in its Photos.
  ALTER TABLE remote_share ADD COLUMN kind TEXT NOT NULL DEFAULT 'album' CHECK (kind IN ('album', 'library'));
  ALTER TABLE remote_share ADD COLUMN since TEXT;
  ALTER TABLE remote_share ADD COLUMN in_photos INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE remote_asset ADD COLUMN taken_local TEXT GENERATED ALWAYS AS (json_extract(data, '$.takenLocal')) VIRTUAL;
  CREATE INDEX remote_asset_taken ON remote_asset (share_id, taken_local);
  DROP TRIGGER remote_share_changed;
  CREATE TRIGGER remote_share_changed AFTER UPDATE OF name, access, accepted_at, since, in_photos ON remote_share
  WHEN OLD.name IS NOT NEW.name OR OLD.access IS NOT NEW.access OR OLD.accepted_at IS NOT NEW.accepted_at
    OR OLD.since IS NOT NEW.since OR OLD.in_photos IS NOT NEW.in_photos
  BEGIN ${queueFromTrigger('remote', 'SELECT id FROM library WHERE owner_id = NEW.user_id')} END;
  `,
  `
  -- What a search reads of each photo, here and from other servers: its file's name, description,
  -- camera and place. Indexed in pieces of three letters, so a word is found anywhere in it ("paul"
  -- finds São Paulo) without reading every photo, and kept by the triggers below whichever write
  -- changes it.
  CREATE TABLE search_text (
    n INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE search_index USING fts5 (text, content = 'search_text', content_rowid = 'n', tokenize = 'trigram remove_diacritics 1');
  INSERT INTO search_text (id, text) SELECT asset.id, ${assetText('asset.id')} FROM asset;
  INSERT INTO search_text (id, text) SELECT remote_asset.id, ${remoteText('remote_asset')} FROM remote_asset;
  INSERT INTO search_index (search_index) VALUES ('rebuild');

  -- A search's matches are looked up by id: this says of each whether the timeline shows it, whose
  -- it is and when it was taken, without reading the photo's row.
  CREATE INDEX asset_listed ON asset (id, library_id, taken_local) WHERE ${listed('asset')};

  CREATE TRIGGER search_text_added AFTER INSERT ON search_text BEGIN INSERT INTO search_index (rowid, text) VALUES (NEW.n, NEW.text); END;
  CREATE TRIGGER search_text_changed AFTER UPDATE OF text ON search_text WHEN OLD.text IS NOT NEW.text
  BEGIN
    INSERT INTO search_index (search_index, rowid, text) VALUES ('delete', OLD.n, OLD.text);
    INSERT INTO search_index (rowid, text) VALUES (NEW.n, NEW.text);
  END;
  CREATE TRIGGER search_text_gone AFTER DELETE ON search_text
  BEGIN INSERT INTO search_index (search_index, rowid, text) VALUES ('delete', OLD.n, OLD.text); END;

  CREATE TRIGGER asset_text_added AFTER INSERT ON asset BEGIN INSERT INTO search_text (id, text) VALUES (NEW.id, ${assetText('NEW.id')}); END;
  CREATE TRIGGER asset_text_changed AFTER UPDATE OF description, camera, place_area, place_city, place_region, place_country ON asset
  BEGIN UPDATE search_text SET text = ${assetText('NEW.id')} WHERE id = NEW.id; END;
  CREATE TRIGGER asset_text_gone AFTER DELETE ON asset BEGIN DELETE FROM search_text WHERE id = OLD.id; END;
  CREATE TRIGGER asset_file_text_added AFTER INSERT ON asset_file WHEN NEW.role = 'original'
  BEGIN UPDATE search_text SET text = ${assetText('NEW.asset_id')} WHERE id = NEW.asset_id; END;
  CREATE TRIGGER asset_file_text_changed AFTER UPDATE OF path, role, asset_id ON asset_file
  BEGIN
    UPDATE search_text SET text = ${assetText('OLD.asset_id')} WHERE id = OLD.asset_id;
    UPDATE search_text SET text = ${assetText('NEW.asset_id')} WHERE id = NEW.asset_id;
  END;
  CREATE TRIGGER asset_file_text_gone AFTER DELETE ON asset_file WHEN OLD.role = 'original'
  BEGIN UPDATE search_text SET text = ${assetText('OLD.asset_id')} WHERE id = OLD.asset_id; END;
  CREATE TRIGGER remote_asset_text_added AFTER INSERT ON remote_asset BEGIN INSERT INTO search_text (id, text) VALUES (NEW.id, ${remoteText('NEW')}); END;
  CREATE TRIGGER remote_asset_text_changed AFTER UPDATE OF data ON remote_asset BEGIN UPDATE search_text SET text = ${remoteText('NEW')} WHERE id = NEW.id; END;
  CREATE TRIGGER remote_asset_text_gone AFTER DELETE ON remote_asset BEGIN DELETE FROM search_text WHERE id = OLD.id; END;

  -- How many photos the timeline shows of each month, for a library here or a share from another
  -- server: the month list is read on every open, and counting it from the photos grew with them.
  CREATE TABLE month_count (
    library_id TEXT NOT NULL,
    month TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (library_id, month)
  ) WITHOUT ROWID;
  INSERT INTO month_count SELECT library_id, substr(taken_local, 1, 7), count(*) FROM asset WHERE ${listed('asset')} GROUP BY 1, 2;
  INSERT INTO month_count SELECT share_id, substr(taken_local, 1, 7), count(*) FROM remote_asset GROUP BY 1, 2;

  CREATE TRIGGER asset_month_added AFTER INSERT ON asset WHEN ${listed('NEW')}
  BEGIN ${countMonth('NEW.library_id', 'NEW.taken_local', 1)} END;
  CREATE TRIGGER asset_month_changed AFTER UPDATE OF library_id, taken_local, deleted_at, ready, archived, album_only ON asset
  BEGIN
    ${countMonth('OLD.library_id', 'OLD.taken_local', -1, listed('OLD'))}
    ${countMonth('NEW.library_id', 'NEW.taken_local', 1, listed('NEW'))}
  END;
  CREATE TRIGGER asset_month_gone AFTER DELETE ON asset WHEN ${listed('OLD')}
  BEGIN ${countMonth('OLD.library_id', 'OLD.taken_local', -1)} END;
  CREATE TRIGGER remote_asset_month_added AFTER INSERT ON remote_asset BEGIN ${countMonth('NEW.share_id', 'NEW.taken_local', 1)} END;
  CREATE TRIGGER remote_asset_month_changed AFTER UPDATE OF share_id, data ON remote_asset
  BEGIN
    ${countMonth('OLD.share_id', 'OLD.taken_local', -1)}
    ${countMonth('NEW.share_id', 'NEW.taken_local', 1)}
  END;
  CREATE TRIGGER remote_asset_month_gone AFTER DELETE ON remote_asset BEGIN ${countMonth('OLD.share_id', 'OLD.taken_local', -1)} END;
  `,
  `
  -- The date an upload gave a photo with none of its own was kept only here, so a database rebuilt
  -- from the folder lost it. The metadata job now writes it to the sidecar; these were filed before.
  UPDATE asset SET sidecar_pending = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(coalesce(asset.sidecar_pending, '[]')) UNION SELECT 'date'))
    WHERE date_source = 'device' AND deleted_at IS NULL;
  ${queueFromTrigger('sidecar', "SELECT id FROM asset WHERE date_source = 'device' AND deleted_at IS NULL")}
  `,
  `
  -- What a photo's pictures were last drawn from, its edit or its original: a thumbnail's address
  -- carries it, so that an edit made or reverted shows instead of the cached picture.
  ALTER TABLE asset ADD COLUMN drawn TEXT;
  UPDATE asset SET drawn = (SELECT d.source_checksum FROM derivative d WHERE d.asset_id = asset.id AND d.kind = 'thumbnail');
  -- An upload that brings an edit to a photo already in the library: the photo, and which of the
  -- upload's files are wanted.
  ALTER TABLE upload ADD COLUMN edit TEXT;
  `,
  `
  -- The app a session last asked with, for an admin to see which devices are behind.
  ALTER TABLE session ADD COLUMN app TEXT;
  -- The build that left something in a share's feed unread, as a newer server's: the next build to
  -- pull the share reads it again from the start.
  ALTER TABLE remote_share ADD COLUMN unread TEXT;
  `,
]

/** A photo here as a search reads it, by its id, which mustn't be named under the aliases inside. */
export function assetText(id: string): string {
  const path = `(SELECT tf.path FROM asset_file tf WHERE tf.asset_id = ta.id AND tf.role = 'original' LIMIT 1)`
  return `coalesce((SELECT concat_ws(' ', ${baseName(path)}, ta.description, ta.camera, ta.place_area, ta.place_city, ta.place_region, ta.place_country)
    FROM asset ta WHERE ta.id = ${id}), '')`
}

/** A photo from another server as a search reads it, from what its server sent. */
export function remoteText(row: string): string {
  const field = (path: string) => `json_extract(${row}.data, '$.${path}')`
  return `concat_ws(' ', ${baseName(field('path'))}, ${field('description')}, ${field('camera')}, ${field('place.area')}, ${field('place.city')},
    ${field('place.region')}, ${field('place.country')})`
}

/** What follows a path's last slash: everything up to it is what rtrim leaves of it when told to take every other character. */
function baseName(path: string): string {
  return `replace(${path}, rtrim(${path}, replace(${path}, '/', '')), '')`
}

/** Whether the timeline shows a photo, as assets.ts's LISTED says it of a row under its own name. */
function listed(row: string): string {
  return `${row}.deleted_at IS NULL AND ${row}.ready = 1 AND ${row}.archived = 0 AND ${row}.album_only = 0`
}

function countMonth(library: string, taken: string, by: 1 | -1, when = '1'): string {
  return by === 1
    ? `INSERT INTO month_count (library_id, month, count) SELECT ${library}, substr(${taken}, 1, 7), 1 WHERE ${when}
         ON CONFLICT (library_id, month) DO UPDATE SET count = count + 1;`
    : `UPDATE month_count SET count = count - 1 WHERE library_id = ${library} AND month = substr(${taken}, 1, 7) AND ${when};`
}

/**
 * A trigger's statements queueing a job for each id the query gives, as `queueJob` does. Not with
 * OR IGNORE: an upsert that fires the trigger imposes its own conflict handling on the trigger's
 * statements, and the duplicate then aborts it.
 */
function queueFromTrigger(kind: string, ids: string): string {
  return `
    INSERT INTO job (kind, asset_id, state, generation, attempts, run_after)
      SELECT '${kind}', q.id, 'queued', 0, 0, 0 FROM (${ids}) q
      WHERE q.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM job j WHERE j.kind = '${kind}' AND j.asset_id = q.id);
    UPDATE job SET generation = generation + 1, state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END,
      attempts = CASE WHEN state = 'running' THEN attempts ELSE 0 END, error = NULL
      WHERE kind = '${kind}' AND asset_id IN (SELECT id FROM (${ids}));`
}

/** `until` stops short of the newest schema, for a test of what a later migration does to rows already there. */
export function openDb(file: string, until = migrations.length): Db {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  migrate(db, until)
  return db
}

function migrate(db: Db, until: number): void {
  const current = db.pragma('user_version', { simple: true }) as number
  if (current > migrations.length) {
    db.close()
    throw new Error(
      `this database was written by a newer Imagery (its schema is ${current}; this build knows ${migrations.length}). ` +
        'Update Imagery, or run the build that last used it. Nothing was changed.',
    )
  }
  for (let version = current; version < until; version++) {
    db.transaction(() => {
      db.exec(migrations[version]!)
      db.pragma(`user_version = ${version + 1}`)
    })()
  }
}

export function getState(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setState(db: Db, key: string, value: string | null): void {
  if (value === null) db.prepare('DELETE FROM state WHERE key = ?').run(key)
  else db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
}

const statements = new WeakMap<Db, Map<string, Database.Statement>>()

/** A statement prepared once for each database, for one run often enough that compiling it again shows. */
export function cached(db: Db, sql: string): Database.Statement {
  let map = statements.get(db)
  if (!map) {
    map = new Map()
    statements.set(db, map)
  }
  let statement = map.get(sql)
  if (!statement) {
    statement = db.prepare(sql)
    map.set(sql, statement)
  }
  return statement
}

const ALBUM_AUDIENCE = `
  SELECT library_id AS lib FROM album WHERE id = @id
  UNION SELECT l.id FROM share_grant g JOIN library l ON l.owner_id = g.user_id WHERE g.album_id = @id AND g.token IS NULL
  UNION SELECT 'fed:' || r.id FROM remote_grant r WHERE r.album_id = @id AND r.accepted_at IS NOT NULL`

const ASSET_AUDIENCE = `
  SELECT al.library_id AS lib FROM album_asset m JOIN album al ON al.id = m.album_id WHERE m.asset_id = @id
  UNION SELECT l.id FROM album_asset m JOIN share_grant g ON g.album_id = m.album_id AND g.token IS NULL
    JOIN library l ON l.owner_id = g.user_id WHERE m.asset_id = @id
  UNION SELECT 'fed:' || r.id FROM album_asset m JOIN remote_grant r ON r.album_id = m.album_id AND r.accepted_at IS NOT NULL
    WHERE m.asset_id = @id`

/**
 * The libraries whose feeds carry an entity besides its own: an album goes to everyone it is shared
 * with, and a photo to everyone who sees it through an album (docs/SHARING.md). Each reader's feed
 * then decides what that reader is shown of it. Someone on another server is read for by their
 * grant, as `fed:<grant id>`, whose feed their server pulls.
 */
export function audienceOf(db: Db, entity: string, id: string): string[] {
  const sql = entity === 'album' ? ALBUM_AUDIENCE : ASSET_AUDIENCE
  return (cached(db, sql).all({ id }) as { lib: string }[]).map((r) => r.lib)
}

/** The feed another server reads for a grant of an album here. */
export const grantFeed = (grantId: string) => `fed:${grantId}`

const PARTNERS = `SELECT l.id AS lib FROM partner p JOIN library l ON l.owner_id = p.user_id WHERE p.library_id = @id
  UNION SELECT 'fed:' || r.id FROM remote_partner r WHERE r.library_id = @id AND r.accepted_at IS NOT NULL`

/**
 * The libraries of everyone a library is shared with whole, and the feeds of those on other servers:
 * found by the library, so a photo gone for good still reaches them.
 */
export function partnersOf(db: Db, libraryId: string): string[] {
  return (cached(db, PARTNERS).all({ id: libraryId }) as { lib: string }[]).map((r) => r.lib)
}

export function recordChange(db: Db, libraryId: string, entityId: string, op: 'upsert' | 'delete', entity = 'asset'): void {
  const partners = entity === 'asset' ? partnersOf(db, libraryId) : []
  recordChangeFor(db, [libraryId, ...audienceOf(db, entity, entityId), ...partners], entityId, op, entity)
}

/** Records a change for exactly these libraries: for a change that has already taken a reader out of the audience. */
export function recordChangeFor(db: Db, libraryIds: Iterable<string>, entityId: string, op: 'upsert' | 'delete', entity = 'asset'): void {
  const insert = cached(db, 'INSERT INTO change_log (library_id, entity, entity_id, op, at) VALUES (?, ?, ?, ?, ?)')
  const at = Date.now()
  let recorded = false
  for (const libraryId of new Set(libraryIds)) {
    insert.run(libraryId, entity, entityId, op, at)
    if (libraryId.startsWith('fed:')) queueJob(db, 'ping', libraryId.slice(4))
    recorded = true
  }
  const listeners = changeListeners.get(db)
  // Told once the write around this one has committed: the transaction is synchronous, and a
  // microtask runs only once it has returned (or thrown, and a listener finds nothing new).
  if (recorded && listeners?.size) queueMicrotask(() => listeners.forEach((listener) => listener()))
}

/**
 * Asks for a job in the same transaction as the write that wants it, as the triggers do; the job
 * loop finds it within a second.
 */
export function queueJob(db: Db, kind: string, id: string, delayMs = 0): void {
  cached(
    db,
    `INSERT INTO job (kind, asset_id, state, generation, attempts, run_after) VALUES (?, ?, 'queued', 0, 0, ?)
     ON CONFLICT (kind, asset_id) DO UPDATE SET
       generation = generation + 1,
       run_after = min(run_after, excluded.run_after),
       state = CASE WHEN state = 'running' THEN 'running' ELSE 'queued' END,
       attempts = CASE WHEN state = 'running' THEN attempts ELSE 0 END,
       error = NULL`,
  ).run(kind, id, Date.now() + delayMs)
}

const changeListeners = new WeakMap<Db, Set<() => void>>()

/** Calls `listener` after each change is recorded, for a feed read waiting on the next one. */
export function onChange(db: Db, listener: () => void): () => void {
  let listeners = changeListeners.get(db)
  if (!listeners) {
    listeners = new Set()
    changeListeners.set(db, listeners)
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}
