import Foundation
import SQLite3

/// Reads the timeline the grid shows straight from the app's database, so a list of tens of
/// thousands of photos never crosses to JavaScript and back. TypeScript owns the schema and writes
/// the query (against the versioned view `timeline_v1`); this only runs it, read-only, beside the
/// app's own connection (the database is in WAL mode, so reading never waits on writing).
enum TimelineReader {
  struct Rows {
    var ids: [String] = []
    var favorites: [Bool] = []
    var videos: [Bool] = []
    var durations: [Int?] = []
    var thumbhashes: [String?] = []
    /// When each was taken, in milliseconds, from the query's tenth column where it has one.
    var dates: [Double] = []
    /// Whether each is safely on the server, from the eleventh.
    var backed: [Bool] = []
    /// When each went into the trash, in milliseconds, from the thirteenth: only the trash's query has one.
    var deleted: [Double?] = []
  }

  private static var connections: [String: OpaquePointer] = [:]
  private static let lock = NSLock()

  /// The query's rows: its columns are id, favorite, video, duration_ms, thumbhash, in that order,
  /// and the tenth, `sort`, when each was taken.
  static func read(path: String, query: String) -> Rows? {
    lock.lock()
    defer { lock.unlock() }
    guard let db = connection(path) else {
      return nil
    }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, query, -1, &statement, nil) == SQLITE_OK, let statement else {
      return nil
    }
    defer {
      sqlite3_finalize(statement)
    }
    var rows = Rows()
    let dated = sqlite3_column_count(statement) > 9
    let knowsBacked = sqlite3_column_count(statement) > 10
    let trashed = sqlite3_column_count(statement) > 12
    while sqlite3_step(statement) == SQLITE_ROW {
      guard let id = sqlite3_column_text(statement, 0) else {
        continue
      }
      rows.ids.append(String(cString: id))
      rows.favorites.append(sqlite3_column_int64(statement, 1) != 0)
      rows.videos.append(sqlite3_column_int64(statement, 2) != 0)
      rows.durations.append(sqlite3_column_type(statement, 3) == SQLITE_NULL ? nil : Int(sqlite3_column_int64(statement, 3)))
      rows.thumbhashes.append(sqlite3_column_text(statement, 4).map { String(cString: $0) })
      rows.dates.append(dated ? sqlite3_column_double(statement, 9) : 0)
      rows.backed.append(knowsBacked && sqlite3_column_int64(statement, 10) != 0)
      rows.deleted.append(trashed && sqlite3_column_type(statement, 12) != SQLITE_NULL ? sqlite3_column_double(statement, 12) : nil)
    }
    return rows
  }

  private static func connection(_ path: String) -> OpaquePointer? {
    if let open = connections[path] {
      return open
    }
    var db: OpaquePointer?
    guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil) == SQLITE_OK, let db else {
      return nil
    }
    sqlite3_busy_timeout(db, 2000)
    connections[path] = db
    return db
  }
}
