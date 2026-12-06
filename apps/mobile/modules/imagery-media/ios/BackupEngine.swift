import Foundation
import Photos
import Security
import UIKit

/// What TypeScript tells the runner: the server, the session's token, and whether backup is on.
/// Kept natively, the token in the Keychain readable after first unlock, so a background wake with
/// no JavaScript running can still reach the server.
struct BackupConfig {
  var url: String?
  var token: String?
  /// The runner may upload: backup is on, or there are photos chosen to back up with it off.
  var enabled: Bool
  var deviceName: String?
  /// New photos join the queue by themselves, in a background wake too; off, only chosen ones do.
  var automatic: Bool

  private static let service = "com.porksphere.imagery.backup"

  static func load() -> BackupConfig {
    let defaults = UserDefaults.standard
    return BackupConfig(
      url: defaults.string(forKey: "imagery.backup.url"),
      token: readToken(),
      enabled: defaults.bool(forKey: "imagery.backup.enabled"),
      deviceName: defaults.string(forKey: "imagery.backup.deviceName"),
      automatic: defaults.object(forKey: "imagery.backup.automatic") as? Bool ?? defaults.bool(forKey: "imagery.backup.enabled")
    )
  }

  func save() {
    let defaults = UserDefaults.standard
    defaults.set(url, forKey: "imagery.backup.url")
    defaults.set(enabled, forKey: "imagery.backup.enabled")
    defaults.set(deviceName, forKey: "imagery.backup.deviceName")
    defaults.set(automatic, forKey: "imagery.backup.automatic")
    Self.writeToken(token)
  }

  private static func readToken() -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: "token",
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var result: AnyObject?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else {
      return nil
    }
    return String(data: data, encoding: .utf8)
  }

  private static func writeToken(_ token: String?) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: "token",
    ]
    SecItemDelete(query as CFDictionary)
    guard let token, let data = token.data(using: .utf8) else {
      return
    }
    var item = query
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
    SecItemAdd(item as CFDictionary, nil)
  }
}

struct BackupFailure: Error {
  let message: String
  /// The HTTP status, 0 when the server couldn't be reached at all.
  let status: Int
}

/// The server's upload API, as the contracts describe it.
struct BackupServer {
  let url: String
  let token: String

  struct Upload {
    let id: String
    let partSize: Int
    let files: [(index: Int, parts: Int)]
  }

  private func send(_ path: String, json: Any? = nil) async throws -> Any? {
    guard let target = URL(string: url + path) else {
      throw BackupFailure(message: "The server's address isn't a URL.", status: -1)
    }
    var request = URLRequest(url: target)
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    if let json {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: json)
    }
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await URLSession.shared.data(for: request)
    } catch {
      throw BackupFailure(message: "Couldn't reach the server. \(error.localizedDescription)", status: 0)
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let body = try? JSONSerialization.jsonObject(with: data)
    guard (200..<300).contains(status) else {
      let message = (body as? [String: Any])?["error"] as? String
      throw BackupFailure(message: message ?? "The server answered \(status).", status: status)
    }
    return body
  }

  /// Whether the library holds this checksum: missing, present, trashed or tombstoned. And
  /// whether the server keeps an edit with its photo, which one that does says of every photo
  /// asked about; one from before would file an edit as a photo of its own.
  func check(_ checksum: String) async throws -> (status: String, keepsEdits: Bool) {
    let body = try await send("/api/uploads/check", json: ["checksums": [checksum]]) as? [String: Any]
    let result = (body?["results"] as? [[String: Any]])?.first
    return (status: result?["status"] as? String ?? "missing", keepsEdits: result?["edited"] != nil)
  }

  /// Starts an upload, or says the library already has the asset (nil).
  func create(_ asset: ExportedAsset, deviceName: String?) async throws -> Upload? {
    var payload: [String: Any] = [
      "files": asset.files.map { ["role": $0.role, "name": $0.name, "size": $0.size, "checksum": $0.checksum] },
    ]
    if let takenAt = asset.takenAt {
      payload["takenAt"] = takenAt
    }
    if let deviceName, !deviceName.isEmpty {
      payload["deviceName"] = String(deviceName.prefix(128))
    }
    let body = try await send("/api/uploads", json: payload) as? [String: Any]
    guard body?["status"] as? String == "upload" else {
      return nil
    }
    guard let id = body?["uploadId"] as? String,
      let partSize = body?["partSize"] as? Int,
      let plan = body?["files"] as? [[String: Any]]
    else {
      throw BackupFailure(message: "The server's answer to an upload wasn't understood.", status: -1)
    }
    let files: [(index: Int, parts: Int)] = plan.compactMap { entry in
      guard let index = entry["index"] as? Int, let parts = entry["parts"] as? Int else {
        return nil
      }
      return (index: index, parts: parts)
    }
    return Upload(id: id, partSize: partSize, files: files)
  }

  func partURL(_ upload: String, file: Int, part: Int) -> URL? {
    URL(string: "\(url)/api/uploads/\(upload)/files/\(file)/parts/\(part)")
  }

  func complete(_ upload: String) async throws {
    _ = try await send("/api/uploads/\(upload)/complete")
  }
}

/// Which item and upload a background task belongs to, carried in its description so the answer
/// can be matched after the app was suspended or relaunched.
struct TaskTag: CustomStringConvertible {
  let item: String
  let upload: String

  init(item: String, upload: String) {
    self.item = item
    self.upload = upload
  }

  init?(_ text: String?) {
    guard let parts = text?.components(separatedBy: "\n"), parts.count == 2 else {
      return nil
    }
    item = parts[0]
    upload = parts[1]
  }

  var description: String {
    "\(item)\n\(upload)"
  }
}

/// Asks iOS for time to finish something started while the app was in front or woken.
final class BackgroundWork {
  private var id = UIBackgroundTaskIdentifier.invalid

  func begin() {
    DispatchQueue.main.async {
      self.id = UIApplication.shared.beginBackgroundTask(withName: "Imagery backup") { [weak self] in
        self?.end()
      }
    }
  }

  func end() {
    DispatchQueue.main.async {
      if self.id != .invalid {
        UIApplication.shared.endBackgroundTask(self.id)
        self.id = .invalid
      }
    }
  }
}

/// The background runner. Each asset in the queue is exported and hashed, checked with the server,
/// created there, and its parts handed to a background URLSession, which goes on with them while
/// the app is suspended and wakes it when they land, to complete the upload. It is started by
/// TypeScript while the app is open and by iOS's background tasks while it isn't, and does nothing
/// clever: what to back up, retries a person can see, and the wording are TypeScript's.
final class BackupEngine: NSObject, URLSessionTaskDelegate, URLSessionDataDelegate {
  static let shared = BackupEngine()
  static let sessionIdentifier = "com.porksphere.imagery.backup"
  static let changed = Notification.Name("ImageryBackupChanged")
  /// Assets exported and waiting on their uploads at once, so the library is never copied out whole.
  private static let ahead = 2

  let store = BackupStore()
  var backgroundCompletion: (() -> Void)?
  private let lock = NSLock()
  private var lastNotified: NSDictionary?
  private var running = false
  private var stopRequested = false
  private var waiters: [() -> Void] = []
  private var state = "idle"
  private var message: String?
  private var current: URLSession?

  private override init() {
    super.init()
  }

  /// The background session, made again on every launch so it picks up the transfers that went on
  /// while the app was away.
  var session: URLSession {
    lock.lock()
    defer { lock.unlock() }
    if let current {
      return current
    }
    let configuration = URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
    configuration.sessionSendsLaunchEvents = true
    configuration.isDiscretionary = false
    configuration.allowsCellularAccess = true
    configuration.timeoutIntervalForResource = 7 * 24 * 60 * 60
    let made = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    current = made
    return made
  }

  // MARK: - What TypeScript and the background tasks call

  func enqueue(_ ids: [String], created: [Double], again: [String] = []) {
    store.enqueue(ids.map(Self.localIdentifier), created: created, again: Set(again.map(Self.localIdentifier)))
    notify()
  }

  /// Backs up what's queued until nothing is left to prepare, the server can't be reached, the
  /// deadline passes, or `stop` is asked; `finished` is called then.
  func run(until deadline: Date? = nil, finished: (() -> Void)? = nil) {
    lock.lock()
    if let finished {
      waiters.append(finished)
    }
    if running {
      lock.unlock()
      return
    }
    running = true
    stopRequested = false
    lock.unlock()
    Task.detached(priority: .utility) { [weak self] in
      guard let self else {
        return
      }
      await self.loop(until: deadline)
      self.lock.lock()
      self.running = false
      let done = self.waiters
      self.waiters = []
      self.lock.unlock()
      self.notify()
      for waiter in done {
        waiter()
      }
    }
  }

  /// Stops preparing assets. With `cancel`, the uploads under way are dropped too, and their assets
  /// go back in the queue.
  func stop(cancel: Bool) {
    lock.lock()
    stopRequested = true
    lock.unlock()
    guard cancel else {
      return
    }
    session.getAllTasks { tasks in
      for task in tasks {
        task.cancel()
      }
    }
    for item in store.items(in: ["exporting", "uploading", "completing"]) {
      removeFiles(item.files)
      store.setState(item.id, "pending")
    }
    notify()
  }

  /// Signed out, or another server: nothing queued is kept.
  func forget() {
    stop(cancel: true)
    store.clear()
    try? FileManager.default.removeItem(at: BackupStore.filesDirectory)
    try? FileManager.default.createDirectory(at: BackupStore.filesDirectory, withIntermediateDirectories: true)
    setState("idle", nil)
  }

  /// Photos taken since the newest one TypeScript queued join the queue, for a background wake.
  func detectNew() {
    guard BackupConfig.load().automatic, let newest = Double(store.meta("newest") ?? ""), newest > 0 else {
      return
    }
    let options = PHFetchOptions()
    options.predicate = NSPredicate(format: "creationDate > %@", Date(timeIntervalSince1970: newest / 1000) as NSDate)
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
    let result = PHAsset.fetchAssets(with: options)
    var ids: [String] = []
    var created: [Double] = []
    result.enumerateObjects { asset, _, _ in
      ids.append(asset.localIdentifier)
      created.append((asset.creationDate?.timeIntervalSince1970 ?? 0) * 1000)
    }
    if !ids.isEmpty {
      enqueue(ids, created: created)
    }
  }

  func status() -> [String: Any] {
    let counts = store.counts()
    lock.lock()
    var status: [String: Any] = [
      "state": running && state == "idle" ? "running" : state,
      "running": running,
      "waiting": counts.waiting,
      "active": counts.active,
      "done": counts.done,
      "failed": counts.failed,
    ]
    if let message {
      status["message"] = message
    }
    lock.unlock()
    return status
  }

  // MARK: - The loop

  private enum Outcome {
    case next
    case stop(String, String?)
  }

  private func shouldStop(_ deadline: Date?) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopRequested || (deadline.map { Date() > $0 } ?? false)
  }

  private func loop(until deadline: Date?) async {
    await reconcile()
    let config = BackupConfig.load()
    guard config.enabled else {
      setState("off", nil)
      return
    }
    guard let url = config.url, let token = config.token else {
      setState("signed-out", nil)
      return
    }
    let server = BackupServer(url: url, token: token)
    setState("running", nil)
    // Uploads whose parts all landed while the app was away are finished first.
    for item in store.items(in: ["completing"]) {
      await complete(item.id, server: server)
    }
    while !shouldStop(deadline) {
      if store.count(in: ["uploading"]) >= Self.ahead {
        try? await Task.sleep(nanoseconds: 500_000_000)
        continue
      }
      guard let item = store.next() else {
        break
      }
      if case .stop(let state, let message) = await backUp(item, server: server, deviceName: config.deviceName) {
        setState(state, message)
        return
      }
    }
    setState("idle", nil)
  }

  private func backUp(_ item: BackupStore.Item, server: BackupServer, deviceName: String?) async -> Outcome {
    store.setState(item.id, "exporting")
    notify()
    // Here again after it went up, because the photo changed. Most changes are a favorite or an
    // album, not an edit, and the few kilobytes that name its edit say so without reading the
    // photo again, which for one kept in iCloud is a download of it.
    if let sent = item.sentEdit {
      // Read before its edit is: an edit made in between is then newer than this, and looked at again.
      let modified = PHAsset.fetchAssets(withLocalIdentifiers: [item.id], options: nil).firstObject?.modificationDate
      if let mark = await editMark(item.id), mark == sent {
        store.setSending(item.id, edit: mark, modified: (modified?.timeIntervalSince1970 ?? 0) * 1000)
        store.finish(item.id, "done")
        notify()
        return .next
      }
    }
    let asset: ExportedAsset
    do {
      asset = try await exportAsset(item.id, into: BackupStore.filesDirectory)
    } catch {
      store.fail(item.id, error.localizedDescription)
      notify()
      return .next
    }
    let paths = asset.files.map(\.url.path)
    store.setFiles(item.id, paths)
    store.setChecksum(item.id, asset.files[0].checksum)
    do {
      let (status, keepsEdits) = try await server.check(asset.files[0].checksum)
      // Only what such a server is given counts as an edit sent: the photo is looked at again
      // once the server is one that keeps edits.
      if keepsEdits {
        store.setSending(item.id, edit: asset.edit, modified: asset.modified)
      }
      if status == "trashed" || status == "tombstoned" {
        removeFiles(paths)
        store.finish(item.id, "skipped")
        notify()
        return .next
      }
      // A photo the server has may still lack this edit of it: it is offered, and the server's
      // answer names the files it wants, the edit alone.
      if status == "present", !keepsEdits || !asset.files.contains(where: { $0.role == "rendition" }) {
        removeFiles(paths)
        store.finish(item.id, "done")
        notify()
        return .next
      }
      guard let upload = try await server.create(asset, deviceName: deviceName) else {
        removeFiles(paths)
        store.finish(item.id, "done")
        notify()
        return .next
      }
      // A file in one part is uploaded as it is; a larger one is cut into a file per part, since a
      // background session uploads only whole files.
      var parts: [(file: Int, part: Int, url: URL)] = []
      var made: [String] = []
      for plan in upload.files where plan.index < asset.files.count {
        let file = asset.files[plan.index]
        if plan.parts <= 1 {
          parts.append((file: plan.index, part: 0, url: file.url))
          continue
        }
        for part in 0..<plan.parts {
          let offset = part * upload.partSize
          let piece = try slice(file.url, offset: offset, length: min(upload.partSize, file.size - offset))
          made.append(piece.path)
          parts.append((file: plan.index, part: part, url: piece))
        }
      }
      store.setUpload(item.id, uploadID: upload.id, parts: parts.count, files: paths + made)
      let tag = TaskTag(item: item.id, upload: upload.id).description
      for part in parts {
        guard let target = server.partURL(upload.id, file: part.file, part: part.part) else {
          continue
        }
        var request = URLRequest(url: target)
        request.httpMethod = "PUT"
        request.setValue("Bearer \(server.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let task = session.uploadTask(with: request, fromFile: part.url)
        task.taskDescription = tag
        task.resume()
      }
      notify()
      return .next
    } catch let failure as BackupFailure {
      removeFiles(store.item(item.id)?.files ?? paths)
      if failure.status == 0 {
        store.setState(item.id, "pending")
        return .stop("offline", failure.message)
      }
      if failure.status == 401 {
        store.setState(item.id, "pending")
        return .stop("signed-out", failure.message)
      }
      store.fail(item.id, failure.message)
      notify()
      return .next
    } catch {
      removeFiles(store.item(item.id)?.files ?? paths)
      store.fail(item.id, error.localizedDescription)
      notify()
      return .next
    }
  }

  private func complete(_ id: String, server: BackupServer) async {
    guard let item = store.item(id), let upload = item.uploadID else {
      store.setState(id, "pending")
      return
    }
    do {
      try await server.complete(upload)
      removeFiles(item.files)
      store.finish(id, "done")
    } catch let failure as BackupFailure where failure.status == 0 {
      // Still "completing": tried again on the next run.
      return
    } catch let failure as BackupFailure {
      removeFiles(item.files)
      store.fail(id, failure.message)
    } catch {
      removeFiles(item.files)
      store.fail(id, error.localizedDescription)
    }
    notify()
  }

  /// Puts the queue right after the app was away: an upload whose transfers no longer exist (the
  /// app was quit from the switcher) starts again, and one whose parts all landed is completed.
  private func reconcile() async {
    let tasks = await session.allTasks
    let live = Set(tasks.compactMap { TaskTag($0.taskDescription)?.upload })
    for item in store.items(in: ["uploading", "exporting"]) {
      if item.state == "uploading", let upload = item.uploadID, live.contains(upload) {
        continue
      }
      if item.state == "uploading", item.parts > 0, item.done >= item.parts {
        store.setState(item.id, "completing")
        continue
      }
      removeFiles(item.files)
      store.setState(item.id, "pending")
    }
  }

  // MARK: - The background session

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let tag = TaskTag(task.taskDescription),
      let item = store.item(tag.item),
      item.uploadID == tag.upload,
      item.state == "uploading"
    else {
      return
    }
    let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
    if error == nil, (200..<300).contains(status) {
      let progress = store.partDone(tag.item)
      if progress.done >= progress.parts {
        store.setState(tag.item, "completing")
        let config = BackupConfig.load()
        if let url = config.url, let token = config.token {
          let work = BackgroundWork()
          work.begin()
          Task {
            await self.complete(tag.item, server: BackupServer(url: url, token: token))
            work.end()
            // A woken app goes on to the next assets while it has time.
            self.run()
          }
        }
      }
      notify()
      return
    }
    // One part failing fails the upload: the rest are dropped, and the asset is tried again whole.
    session.getAllTasks { tasks in
      for other in tasks where TaskTag(other.taskDescription)?.upload == tag.upload {
        other.cancel()
      }
    }
    removeFiles(item.files)
    if let urlError = error as? URLError, [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost].contains(urlError.code) {
      store.setState(tag.item, "pending")
      setState("offline", urlError.localizedDescription)
    } else if status == 401 {
      store.setState(tag.item, "pending")
      setState("signed-out", "The server signed this iPhone out.")
    } else {
      store.fail(tag.item, error?.localizedDescription ?? "The server refused part of the upload (\(status)).")
    }
    notify()
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    DispatchQueue.main.async {
      let completion = self.backgroundCompletion
      self.backgroundCompletion = nil
      completion?()
    }
  }

  // MARK: - Helpers

  private static func localIdentifier(_ id: String) -> String {
    id.hasPrefix("ph://") ? String(id.dropFirst(5)) : id
  }

  private func removeFiles(_ paths: [String]) {
    for path in paths {
      try? FileManager.default.removeItem(atPath: path)
    }
  }

  private func slice(_ source: URL, offset: Int, length: Int) throws -> URL {
    let target = BackupStore.filesDirectory.appendingPathComponent("\(UUID().uuidString).part")
    let input = try FileHandle(forReadingFrom: source)
    defer {
      try? input.close()
    }
    try input.seek(toOffset: UInt64(offset))
    let data = try input.read(upToCount: length) ?? Data()
    try data.write(to: target)
    return target
  }

  private func setState(_ state: String, _ message: String?) {
    lock.lock()
    self.state = state
    self.message = message
    lock.unlock()
    notify()
  }

  /// Tells JavaScript only when the status has changed. Told the same thing again, the app could
  /// answer it again, and the two would go round as fast as they can: that was the app's freezes.
  private func notify() {
    let status = self.status()
    let current = status as NSDictionary
    lock.lock()
    let same = lastNotified?.isEqual(current) ?? false
    if !same {
      lastNotified = current
    }
    lock.unlock()
    if same {
      return
    }
    Watchdog.shared.note("runner \(status["state"] ?? "") waiting \(status["waiting"] ?? 0) active \(status["active"] ?? 0)")
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: Self.changed, object: nil, userInfo: status)
    }
  }
}
