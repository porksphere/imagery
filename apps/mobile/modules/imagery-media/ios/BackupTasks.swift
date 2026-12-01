import BackgroundTasks
import ExpoModulesCore
import UIKit

/// Wakes the background runner: iOS's processing and refresh tasks, scheduled each time the app
/// goes to the background, and the background session's events, which relaunch the app to hear
/// that its uploads landed.
public final class ImageryAppDelegate: ExpoAppDelegateSubscriber {
  static let processing = "com.porksphere.imagery.backup"
  static let refresh = "com.porksphere.imagery.refresh"

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Both identifiers are in Info.plist's BGTaskSchedulerPermittedIdentifiers, without which
    // registering them stops the app at launch.
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.processing, using: nil) { task in
      Self.handle(task, seconds: nil)
    }
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refresh, using: nil) { task in
      Self.handle(task, seconds: 25)
    }
    _ = BackupEngine.shared.session
    return true
  }

  public func applicationDidEnterBackground(_ application: UIApplication) {
    Self.schedule()
  }

  public func application(
    _ application: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    // Expo answers the system once every subscriber has, so a session that isn't ours is answered
    // for at once.
    guard identifier == BackupEngine.sessionIdentifier else {
      completionHandler()
      return
    }
    BackupEngine.shared.backgroundCompletion = completionHandler
    _ = BackupEngine.shared.session
  }

  static func schedule() {
    guard BackupConfig.load().enabled else {
      return
    }
    let processing = BGProcessingTaskRequest(identifier: Self.processing)
    processing.requiresNetworkConnectivity = true
    processing.requiresExternalPower = false
    try? BGTaskScheduler.shared.submit(processing)
    // The short wakes are for finding new photos, which only automatic backup does.
    guard BackupConfig.load().automatic else {
      return
    }
    let refresh = BGAppRefreshTaskRequest(identifier: Self.refresh)
    refresh.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(refresh)
  }

  private static func handle(_ task: BGTask, seconds: TimeInterval?) {
    schedule()
    let engine = BackupEngine.shared
    task.expirationHandler = {
      engine.stop(cancel: false)
    }
    engine.detectNew()
    engine.run(until: seconds.map { Date(timeIntervalSinceNow: $0) }) {
      task.setTaskCompleted(success: true)
    }
  }
}
