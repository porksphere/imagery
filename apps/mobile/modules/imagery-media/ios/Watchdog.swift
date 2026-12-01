import Foundation
import MetricKit
import UIKit

/// Notices when the main thread or the JavaScript thread stops answering, and keeps what led up to
/// it on disk as it happens: a hang ends as often in the app being closed as in it coming back, so
/// the report a restarted app copies has to have been written during the hang. MetricKit's own
/// hang reports, with the main thread's stack, are kept beside it as the system delivers them.
final class Watchdog: NSObject, MXMetricManagerSubscriber {
  static let shared = Watchdog()

  /// Silent this long before a thread counts as hung: past anything a busy frame or a long list
  /// read takes, short of the time a person waits before giving up.
  private static let mainLimit: CFAbsoluteTime = 2
  private static let jsLimit: CFAbsoluteTime = 3
  private static let keepNotes = 80
  private static let keepHangs = 10
  private static let keepSystemReports = 4

  private let lock = NSLock()
  private var notes: [String] = []
  private var mainBeat = CFAbsoluteTimeGetCurrent()
  private var jsBeat: CFAbsoluteTime?
  private var active = true
  private var started = false

  // The watchdog's queue alone touches these.
  private let queue = DispatchQueue(label: "com.porksphere.imagery.watchdog", qos: .utility)
  private var timer: DispatchSourceTimer?
  private var hanging: [String: CFAbsoluteTime] = [:]
  private var lastWrite: CFAbsoluteTime = 0
  private var hangs: [[String: Any]] = []
  private var systemReports: [Any] = []

  private static var directory: URL {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return support.appendingPathComponent("imagery-diagnostics", isDirectory: true)
  }

  private static var hangsFile: URL { directory.appendingPathComponent("hangs.json") }
  private static var systemFile: URL { directory.appendingPathComponent("metrickit.json") }

  private static let clock: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "HH:mm:ss.SSS"
    return formatter
  }()

  private static func stamp(_ time: CFAbsoluteTime) -> String {
    ISO8601DateFormatter().string(from: Date(timeIntervalSinceReferenceDate: time))
  }

  func start() {
    lock.lock()
    if started {
      lock.unlock()
      return
    }
    started = true
    lock.unlock()
    try? FileManager.default.createDirectory(at: Self.directory, withIntermediateDirectories: true)
    queue.sync {
      load()
    }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(resignedActive), name: UIApplication.willResignActiveNotification, object: nil)
    MXMetricManager.shared.add(self)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 1, repeating: 0.5)
    timer.setEventHandler { [weak self] in
      self?.tick()
    }
    timer.resume()
    queue.async {
      self.timer = timer
    }
    note("launch")
  }

  /// JavaScript says it is still running, once a second.
  func beatJS() {
    lock.lock()
    jsBeat = CFAbsoluteTimeGetCurrent()
    lock.unlock()
  }

  /// One line of what the app was doing, for the report of a hang that follows it.
  func note(_ text: String) {
    let line = "\(Self.clock.string(from: Date())) \(text.prefix(160))"
    lock.lock()
    notes.append(line)
    if notes.count > Self.keepNotes {
      notes.removeFirst(notes.count - Self.keepNotes)
    }
    lock.unlock()
  }

  /// The hangs on record, newest last, and the system's own reports.
  func report() -> [String: Any] {
    queue.sync {
      var all = hangs
      for (thread, start) in hanging {
        all.append(entry(thread, start: start, seconds: CFAbsoluteTimeGetCurrent() - start, ongoing: true))
      }
      return ["hangs": all, "system": systemReports]
    }
  }

  @objc private func becameActive() {
    lock.lock()
    active = true
    // Timers stood still in the background: neither thread has had the chance to answer yet.
    mainBeat = CFAbsoluteTimeGetCurrent()
    if jsBeat != nil {
      jsBeat = CFAbsoluteTimeGetCurrent()
    }
    lock.unlock()
    note("active")
  }

  @objc private func resignedActive() {
    lock.lock()
    active = false
    lock.unlock()
    note("inactive")
  }

  private func tick() {
    let now = CFAbsoluteTimeGetCurrent()
    DispatchQueue.main.async { [weak self] in
      guard let self else {
        return
      }
      self.lock.lock()
      self.mainBeat = CFAbsoluteTimeGetCurrent()
      self.lock.unlock()
    }
    lock.lock()
    let isActive = active
    let main = mainBeat
    let js = jsBeat
    lock.unlock()
    guard isActive else {
      return
    }
    check("main", beat: main, now: now, limit: Self.mainLimit)
    if let js {
      check("js", beat: js, now: now, limit: Self.jsLimit)
    }
  }

  private func check(_ thread: String, beat: CFAbsoluteTime, now: CFAbsoluteTime, limit: CFAbsoluteTime) {
    if now - beat > limit {
      if hanging[thread] == nil {
        hanging[thread] = beat
        save()
      } else if now - lastWrite > 5 {
        save()
      }
    } else if let start = hanging[thread] {
      hanging[thread] = nil
      hangs.append(entry(thread, start: start, seconds: beat - start, ongoing: false))
      if hangs.count > Self.keepHangs {
        hangs.removeFirst(hangs.count - Self.keepHangs)
      }
      save()
    }
  }

  private func entry(_ thread: String, start: CFAbsoluteTime, seconds: CFAbsoluteTime, ongoing: Bool) -> [String: Any] {
    lock.lock()
    let recent = Array(notes.suffix(40))
    lock.unlock()
    var entry: [String: Any] = [
      "thread": thread,
      "at": Self.stamp(start),
      "seconds": (seconds * 10).rounded() / 10,
      "notes": recent,
    ]
    if ongoing {
      entry["ongoing"] = true
    }
    return entry
  }

  /// Written while a hang goes on, so one the app is closed in is still on record.
  private func save() {
    lastWrite = CFAbsoluteTimeGetCurrent()
    var all = hangs
    for (thread, start) in hanging {
      all.append(entry(thread, start: start, seconds: lastWrite - start, ongoing: true))
    }
    if let data = try? JSONSerialization.data(withJSONObject: all) {
      try? data.write(to: Self.hangsFile, options: .atomic)
    }
  }

  private func load() {
    if let data = try? Data(contentsOf: Self.hangsFile),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    {
      // A hang still going when the file was last written ended with the app.
      hangs = saved.map { entry in
        guard entry["ongoing"] as? Bool == true else {
          return entry
        }
        var ended = entry
        ended["ongoing"] = nil
        ended["endedBy"] = "app closed"
        return ended
      }
    }
    if let data = try? Data(contentsOf: Self.systemFile),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Any]
    {
      systemReports = saved
    }
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    var received: [Any] = []
    for payload in payloads {
      for hang in payload.hangDiagnostics ?? [] {
        if let object = try? JSONSerialization.jsonObject(with: hang.jsonRepresentation()) {
          received.append(["kind": "hang", "report": object])
        }
      }
      for crash in payload.crashDiagnostics ?? [] {
        if let object = try? JSONSerialization.jsonObject(with: crash.jsonRepresentation()) {
          received.append(["kind": "crash", "report": object])
        }
      }
    }
    guard !received.isEmpty else {
      return
    }
    queue.async {
      self.systemReports.append(contentsOf: received)
      if self.systemReports.count > Self.keepSystemReports {
        self.systemReports.removeFirst(self.systemReports.count - Self.keepSystemReports)
      }
      if let data = try? JSONSerialization.data(withJSONObject: self.systemReports) {
        try? data.write(to: Self.systemFile, options: .atomic)
      }
    }
  }
}
