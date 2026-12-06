import ExpoModulesCore
import Foundation

public class ImageryMediaModule: Module {
  private var backupObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("ImageryMedia")

    AsyncFunction("libraryChanges") { (token: String?) -> [String: Any] in
      LibraryChanges.since(token)
    }

    Events("onBackupChange")

    OnCreate {
      Watchdog.shared.start()
      self.backupObserver = NotificationCenter.default.addObserver(forName: BackupEngine.changed, object: nil, queue: nil) { [weak self] note in
        self?.sendEvent("onBackupChange", (note.userInfo as? [String: Any]) ?? [:])
      }
    }

    OnDestroy {
      if let observer = self.backupObserver {
        NotificationCenter.default.removeObserver(observer)
      }
    }

    Function("configureBackup") { (url: String?, token: String?, enabled: Bool, deviceName: String?, automatic: Bool?) in
      BackupConfig(url: url, token: token, enabled: enabled, deviceName: deviceName, automatic: automatic ?? enabled).save()
      if !enabled {
        BackupEngine.shared.stop(cancel: true)
      }
    }

    Function("enqueueBackup") { (ids: [String], created: [Double], again: [String]?) in
      BackupEngine.shared.enqueue(ids, created: created, again: again ?? [])
    }

    Function("startBackup") {
      BackupEngine.shared.run()
    }

    Function("backupStatus") { () -> [String: Any] in
      BackupEngine.shared.status()
    }

    Function("takeBackupResults") { () -> [[String: Any]] in
      BackupEngine.shared.store.takeResults()
    }

    Function("retryFailedBackups") {
      BackupEngine.shared.store.retryFailed()
      BackupEngine.shared.run()
    }

    Function("forgetBackup") {
      BackupEngine.shared.forget()
    }

    Function("beat") {
      Watchdog.shared.beatJS()
    }

    Function("note") { (text: String) in
      Watchdog.shared.note(text)
    }

    Function("hangReport") { () -> [String: Any] in
      Watchdog.shared.report()
    }

    Function("backupState") { (localID: String) -> String? in
      BackupEngine.shared.store.badge(for: localID)
    }

    AsyncFunction("assetDetails") { (localID: String, exif: Bool) async -> [String: Any]? in
      await AssetDetails.read(localID, exif: exif)
    }

    AsyncFunction("mapSnapshot") { (latitude: Double, longitude: Double, width: Double, height: Double, scale: Double, dark: Bool, meters: Double?) async -> String? in
      await AssetDetails.mapSnapshot(latitude: latitude, longitude: longitude, width: width, height: height, scale: scale, dark: dark, meters: meters ?? 1800)
    }


    AsyncFunction("saveToLibrary") { (originalURL: String, pairedURL: String?, token: String, created: Double, video: Bool) async throws -> String? in
      try await SaveToLibrary.save(originalURL: originalURL, pairedURL: pairedURL, token: token, created: created, video: video)
    }

    // The version CI stamps into the built app, which the app config's version never sees.
    Function("bundleVersion") { () -> [String: String] in
      let info = Bundle.main.infoDictionary ?? [:]
      return [
        "version": info["CFBundleShortVersionString"] as? String ?? "",
        "build": info["CFBundleVersion"] as? String ?? "",
      ]
    }

    View(PhotoGridView.self) {
      Events("onOpen", "onToggle", "onMenu", "onLevel", "onVisibleDates")

      Prop("ids") { (view: PhotoGridView, value: [String]) in
        view.ids = value
      }
      Prop("favorites") { (view: PhotoGridView, value: [Bool]) in
        view.favorites = value
      }
      Prop("durations") { (view: PhotoGridView, value: [String]) in
        view.durations = value
      }
      Prop("dates") { (view: PhotoGridView, value: [Double]) in
        view.dates = value
      }
      Prop("backed") { (view: PhotoGridView, value: [Bool]) in
        view.backed = value
      }
      Prop("columns") { (view: PhotoGridView, value: [Int]) in
        view.columns = value
      }
      Prop("gaps") { (view: PhotoGridView, value: [Double]) in
        view.gaps = value
      }
      Prop("radii") { (view: PhotoGridView, value: [Double]) in
        view.radii = value
      }
      Prop("level") { (view: PhotoGridView, value: Int) in
        view.requestedLevel = value
      }
      Prop("aspectFit") { (view: PhotoGridView, value: Bool) in
        view.aspectFit = value
      }
      Prop("selecting") { (view: PhotoGridView, value: Bool) in
        view.selecting = value
      }
      Prop("selectedIds") { (view: PhotoGridView, value: [String]) in
        view.selectedIDs = Set(value)
      }
      Prop("hiddenId") { (view: PhotoGridView, value: String?) in
        view.hiddenID = value
      }
      Prop("albumIds") { (view: PhotoGridView, value: [String]) in
        view.albumIDs = value
      }
      Prop("albumTitles") { (view: PhotoGridView, value: [String]) in
        view.albumTitles = value
      }
      Prop("listKey") { (view: PhotoGridView, value: String) in
        view.listKey = value
      }
      Prop("serverUrl") { (view: PhotoGridView, value: String?) in
        view.serverURL = value
      }
      Prop("serverToken") { (view: PhotoGridView, value: String?) in
        view.serverToken = value
      }
      Prop("trash") { (view: PhotoGridView, value: Bool) in
        view.trash = value
      }
      Prop("archived") { (view: PhotoGridView, value: Bool) in
        view.archived = value
      }
      Prop("theirIds") { (view: PhotoGridView, value: [String]?) in
        view.theirIDs = Set(value ?? [])
      }
      Prop("removesTheirs") { (view: PhotoGridView, value: Bool?) in
        view.removesTheirs = value ?? false
      }
      Prop("databasePath") { (view: PhotoGridView, value: String?) in
        view.databasePath = value
      }
      Prop("query") { (view: PhotoGridView, value: String?) in
        view.query = value
      }
      Prop("generation") { (view: PhotoGridView, value: Int) in
        view.generation = value
      }

      OnViewDidUpdateProps { (view: PhotoGridView) in
        view.apply()
      }

      AsyncFunction("tileRect") { (view: PhotoGridView, id: String) -> [String: Double]? in
        view.tileRect(id)
      }

      AsyncFunction("diagnostics") { (view: PhotoGridView) -> [String: Any] in
        view.diagnostics()
      }
    }
  }
}
