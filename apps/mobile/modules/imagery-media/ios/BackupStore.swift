import Foundation
import SQLite3

private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// The background runner's queue: one row per photo library asset it has been asked to back up,
/// and what became of it. TypeScript decides what goes in it and reads back what finished
/// (`takeResults`); the runner owns nothing else, so this file is its own and not the app's
/// database, which TypeScript migrates.
final class BackupStore {
  struct Item {
    let id: String
    let state: String
    let checksum: String?
    let uploadID: String?
    let parts: Int
    let done: Int
    let attempts: Int
    let files: [String]
    /// The edit the server was last given with this photo, as `editMark` names one: empty for
    /// none, nil for a photo not sent since edits were followed.
    let sentEdit: String?
  }

  enum Value {
    case text(String?)
    case real(Double)
    case int(Int)
  }

  static let attempts = 3

  static var directory: URL {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return support.appendingPathComponent("imagery-backup", isDirectory: true)
  }

  /// Where an asset's files wait for their uploads: kept until the server has them, which a
  /// temporary folder doesn't promise.
  static var filesDirectory: URL {
    directory.appendingPathComponent("files", isDirectory: true)
  }

  private var db: OpaquePointer?
  private let queue = DispatchQueue(label: "com.porksphere.imagery.backup.store")

  init() {
    try? FileManager.default.createDirectory(at: Self.filesDirectory, withIntermediateDirectories: true)
    let path = Self.directory.appendingPathComponent("queue.sqlite").path
    if sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) != SQLITE_OK {
      db = nil
    }
    run("PRAGMA journal_mode = WAL")
    run("""
      CREATE TABLE IF NOT EXISTS item (
        id TEXT PRIMARY KEY,
        created REAL NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'pending',
        checksum TEXT,
        upload_id TEXT,
        parts INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        files TEXT,
        reported INTEGER NOT NULL DEFAULT 1,
        updated REAL NOT NULL DEFAULT 0
      )
      """)
    // Added after the table shipped; a queue that has them already refuses, which is ignored.
    for column in ["sent_edit TEXT", "sent_modified REAL", "next_edit TEXT", "next_modified REAL"] {
      run("ALTER TABLE item ADD COLUMN \(column)")
    }
    run("CREATE INDEX IF NOT EXISTS item_next ON item (state, created)")
    run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
  }

  // MARK: - Statements

  @discardableResult
  private func run(_ sql: String, _ values: [Value] = [], row: ((OpaquePointer) -> Void)? = nil) -> Bool {
    queue.sync {
      step(sql, values, row: row)
    }
  }

  /// One statement on the store's queue; callers are already on it.
  private func step(_ sql: String, _ values: [Value], row: ((OpaquePointer) -> Void)?) -> Bool {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
      return false
    }
    defer {
      sqlite3_finalize(statement)
    }
    for (offset, value) in values.enumerated() {
      let index = Int32(offset + 1)
      switch value {
      case .text(let text):
        if let text {
          sqlite3_bind_text(statement, index, text, -1, transient)
        } else {
          sqlite3_bind_null(statement, index)
        }
      case .real(let number):
        sqlite3_bind_double(statement, index, number)
      case .int(let number):
        sqlite3_bind_int64(statement, index, Int64(number))
      }
    }
    while true {
      let result = sqlite3_step(statement)
      if result == SQLITE_ROW {
        row?(statement)
      } else {
        return result == SQLITE_DONE
      }
    }
  }

  private static func text(_ statement: OpaquePointer, _ column: Int32) -> String? {
    guard let pointer = sqlite3_column_text(statement, column) else {
      return nil
    }
    return String(cString: pointer)
  }

  private static let columns = "id, state, checksum, upload_id, parts, done, attempts, files, sent_edit"

  private static func item(_ statement: OpaquePointer) -> Item {
    Item(
      id: text(statement, 0) ?? "",
      state: text(statement, 1) ?? "pending",
      checksum: text(statement, 2),
      uploadID: text(statement, 3),
      parts: Int(sqlite3_column_int64(statement, 4)),
      done: Int(sqlite3_column_int64(statement, 5)),
      attempts: Int(sqlite3_column_int64(statement, 6)),
      files: (text(statement, 7) ?? "").split(separator: "\n").map(String.init),
      sentEdit: text(statement, 8)
    )
  }

  private var now: Double {
    Date().timeIntervalSince1970
  }

  // MARK: - The queue

  /// Adds assets to back up; one already in the queue keeps its state, finished or not, unless it
  /// is in `again`: a photo that changed since it went up, which is looked at once more.
  func enqueue(_ ids: [String], created: [Double], again: Set<String> = []) {
    queue.sync {
      _ = step("BEGIN", [], row: nil)
      for (index, id) in ids.enumerated() {
        let date = index < created.count ? created[index] : 0
        _ = step("INSERT OR IGNORE INTO item (id, created, updated) VALUES (?, ?, ?)", [.text(id), .real(date), .real(now)], row: nil)
        if again.contains(id) {
          _ = step("UPDATE item SET state = 'pending', attempts = 0, error = NULL, updated = ? WHERE id = ? AND state = 'done'", [.real(now), .text(id)], row: nil)
        }
      }
      _ = step("COMMIT", [], row: nil)
    }
    if let newest = created.max(), newest > (Double(meta("newest") ?? "") ?? 0) {
      setMeta("newest", String(newest))
    }
  }

  /// The newest asset waiting, or one whose last attempt failed and has attempts left.
  func next() -> Item? {
    var found: Item?
    run(
      "SELECT \(Self.columns) FROM item WHERE state = 'pending' OR (state = 'failed' AND attempts < ?) ORDER BY created DESC LIMIT 1",
      [.int(Self.attempts)]
    ) { statement in
      found = Self.item(statement)
    }
    return found
  }

  func item(_ id: String) -> Item? {
    var found: Item?
    run("SELECT \(Self.columns) FROM item WHERE id = ?", [.text(id)]) { statement in
      found = Self.item(statement)
    }
    return found
  }

  func items(in states: [String]) -> [Item] {
    var found: [Item] = []
    let marks = states.map { _ in "?" }.joined(separator: ", ")
    run("SELECT \(Self.columns) FROM item WHERE state IN (\(marks))", states.map { .text($0) }) { statement in
      found.append(Self.item(statement))
    }
    return found
  }

  func count(in states: [String]) -> Int {
    var total = 0
    let marks = states.map { _ in "?" }.joined(separator: ", ")
    run("SELECT count(*) FROM item WHERE state IN (\(marks))", states.map { .text($0) }) { statement in
      total = Int(sqlite3_column_int64(statement, 0))
    }
    return total
  }

  /// One item's place on its way up, as `badges` words it; nil once it is up or was never asked.
  func badge(for id: String) -> String? {
    var result: String?
    run("SELECT state, attempts FROM item WHERE id = ? AND state NOT IN ('done', 'skipped')", [.text(id)]) { statement in
      let state = Self.text(statement, 0) ?? "pending"
      let attempts = Int(sqlite3_column_int64(statement, 1))
      switch state {
      case "exporting", "uploading", "completing":
        result = "uploading"
      case "failed":
        result = attempts >= Self.attempts ? "failed" : "queued"
      default:
        result = "queued"
      }
    }
    return result
  }

  /// Each item still to go up, and where it is: queued, going up, or failed for good.
  func badges() -> [String: String] {
    var result: [String: String] = [:]
    run("SELECT id, state, attempts FROM item WHERE state NOT IN ('done', 'skipped')", []) { statement in
      guard let id = Self.text(statement, 0) else {
        return
      }
      let state = Self.text(statement, 1) ?? "pending"
      let attempts = Int(sqlite3_column_int64(statement, 2))
      switch state {
      case "exporting", "uploading", "completing":
        result[id] = "uploading"
      case "failed":
        result[id] = attempts >= Self.attempts ? "failed" : "queued"
      default:
        result[id] = "queued"
      }
    }
    return result
  }

  /// Waiting or retrying, finished, and given up on.
  func counts() -> (waiting: Int, active: Int, done: Int, failed: Int) {
    var result = (waiting: 0, active: 0, done: 0, failed: 0)
    run(
      """
      SELECT
        sum(CASE WHEN state = 'pending' OR (state = 'failed' AND attempts < ?) THEN 1 ELSE 0 END),
        sum(CASE WHEN state IN ('exporting', 'uploading', 'completing') THEN 1 ELSE 0 END),
        sum(CASE WHEN state IN ('done', 'skipped') THEN 1 ELSE 0 END),
        sum(CASE WHEN state = 'failed' AND attempts >= ? THEN 1 ELSE 0 END)
      FROM item
      """,
      [.int(Self.attempts), .int(Self.attempts)]
    ) { statement in
      result = (
        Int(sqlite3_column_int64(statement, 0)),
        Int(sqlite3_column_int64(statement, 1)),
        Int(sqlite3_column_int64(statement, 2)),
        Int(sqlite3_column_int64(statement, 3))
      )
    }
    return result
  }

  func setState(_ id: String, _ state: String) {
    run("UPDATE item SET state = ?, updated = ? WHERE id = ?", [.text(state), .real(now), .text(id)])
  }

  func setChecksum(_ id: String, _ checksum: String) {
    run("UPDATE item SET checksum = ?, updated = ? WHERE id = ?", [.text(checksum), .real(now), .text(id)])
  }

  /// The asset's files are out on the network: `parts` uploads under one upload id.
  func setUpload(_ id: String, uploadID: String, parts: Int, files: [String]) {
    run(
      "UPDATE item SET state = 'uploading', upload_id = ?, parts = ?, done = 0, files = ?, updated = ? WHERE id = ?",
      [.text(uploadID), .int(parts), .text(files.joined(separator: "\n")), .real(now), .text(id)]
    )
  }

  func setFiles(_ id: String, _ files: [String]) {
    run("UPDATE item SET files = ? WHERE id = ?", [.text(files.joined(separator: "\n")), .text(id)])
  }

  /// One more part landed; says how many have, of how many.
  func partDone(_ id: String) -> (done: Int, parts: Int) {
    var result = (done: 0, parts: 0)
    queue.sync {
      _ = step("UPDATE item SET done = done + 1, updated = ? WHERE id = ?", [.real(now), .text(id)], row: nil)
      _ = step("SELECT done, parts FROM item WHERE id = ?", [.text(id)]) { statement in
        result = (Int(sqlite3_column_int64(statement, 0)), Int(sqlite3_column_int64(statement, 1)))
      }
    }
    return result
  }

  /// The edit an asset is being sent with, and when the photo had last changed as it was read:
  /// what the server has of it once the upload is done, and not before.
  func setSending(_ id: String, edit: String, modified: Double) {
    run("UPDATE item SET next_edit = ?, next_modified = ? WHERE id = ?", [.text(edit), .real(modified), .text(id)])
  }

  /// The asset is backed up, or needn't be (`skipped`: deleted in the library on the server).
  func finish(_ id: String, _ state: String) {
    run(
      """
      UPDATE item SET state = ?, error = NULL, files = NULL, reported = 0, updated = ?,
        sent_edit = coalesce(next_edit, sent_edit), sent_modified = coalesce(next_modified, sent_modified),
        next_edit = NULL, next_modified = NULL
      WHERE id = ?
      """,
      [.text(state), .real(now), .text(id)]
    )
  }

  func fail(_ id: String, _ error: String) {
    run(
      """
      UPDATE item SET state = 'failed', attempts = attempts + 1, error = ?, files = NULL, reported = 0, updated = ?,
        next_edit = NULL, next_modified = NULL
      WHERE id = ?
      """,
      [.text(error), .real(now), .text(id)]
    )
  }

  /// What finished since TypeScript last asked, each told once.
  func takeResults() -> [[String: Any]] {
    var results: [[String: Any]] = []
    queue.sync {
      _ = step("SELECT id, state, checksum, error, attempts, sent_edit, sent_modified FROM item WHERE reported = 0", [], row: { statement in
        var result: [String: Any] = [
          "id": Self.text(statement, 0) ?? "",
          "state": Self.text(statement, 1) ?? "",
          "attempts": Int(sqlite3_column_int64(statement, 4)),
        ]
        if let checksum = Self.text(statement, 2) {
          result["checksum"] = checksum
        }
        if let error = Self.text(statement, 3) {
          result["error"] = error
        }
        if let edit = Self.text(statement, 5) {
          result["edit"] = edit
          result["modified"] = sqlite3_column_double(statement, 6)
        }
        results.append(result)
      })
      _ = step("UPDATE item SET reported = 1 WHERE reported = 0", [], row: nil)
    }
    return results
  }

  /// Gives every failed asset its attempts back.
  func retryFailed() {
    run("UPDATE item SET state = 'pending', attempts = 0, error = NULL WHERE state = 'failed'")
  }

  func clear() {
    run("DELETE FROM item")
    run("DELETE FROM meta")
  }

  func meta(_ key: String) -> String? {
    var value: String?
    run("SELECT value FROM meta WHERE key = ?", [.text(key)]) { statement in
      value = Self.text(statement, 0)
    }
    return value
  }

  func setMeta(_ key: String, _ value: String) {
    run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [.text(key), .text(value)])
  }
}
