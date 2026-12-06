import Foundation
import Photos

/// What changed in the photo library since a token PhotoKit gave earlier, from its persistent
/// change history, so the app reads only what changed rather than the whole library each time.
/// With no token, or one PhotoKit has let go of, it is everything (`reset`). Hidden assets count
/// as gone, as they leave Photos' own library.
enum LibraryChanges {
  /// The changes as columns, which cross to JavaScript far cheaper than an object per asset.
  static func since(_ archived: String?) -> [String: Any] {
    let library = PHPhotoLibrary.shared()
    let token = (try? NSKeyedArchiver.archivedData(withRootObject: library.currentChangeToken, requiringSecureCoding: true))?
      .base64EncodedString()
    if let archived,
      let data = Data(base64Encoded: archived),
      let previous = try? NSKeyedUnarchiver.unarchivedObject(ofClass: PHPersistentChangeToken.self, from: data),
      let changes = try? library.fetchPersistentChanges(since: previous)
    {
      var upserted = Set<String>()
      var deleted = Set<String>()
      var readable = true
      for change in changes {
        guard let details = try? change.changeDetails(for: .asset) else {
          readable = false
          break
        }
        let touched = details.insertedLocalIdentifiers.union(details.updatedLocalIdentifiers)
        upserted.formUnion(touched)
        deleted.subtract(touched)
        deleted.formUnion(details.deletedLocalIdentifiers)
        upserted.subtract(details.deletedLocalIdentifiers)
      }
      if readable {
        var columns = Columns()
        if !upserted.isEmpty {
          let found = PHAsset.fetchAssets(withLocalIdentifiers: Array(upserted), options: visibleOnly())
          var present = Set<String>()
          found.enumerateObjects { asset, _, _ in
            present.insert(asset.localIdentifier)
            columns.add(asset)
          }
          // Changed and then hidden, or gone since: either way not in the library now.
          deleted.formUnion(upserted.subtracting(present))
        }
        return columns.result(token: token, reset: false, deleted: Array(deleted))
      }
    }
    var columns = Columns()
    let options = visibleOnly()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
    PHAsset.fetchAssets(with: options).enumerateObjects { asset, _, _ in
      columns.add(asset)
    }
    return columns.result(token: token, reset: true, deleted: [])
  }

  private static func visibleOnly() -> PHFetchOptions {
    let options = PHFetchOptions()
    options.includeHiddenAssets = false
    options.predicate = NSPredicate(format: "mediaType == %d || mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
    return options
  }

  private struct Columns {
    var ids: [String] = []
    var created: [Double] = []
    var modified: [Double] = []
    var widths: [Int] = []
    var heights: [Int] = []
    var videos: [Bool] = []
    var lives: [Bool] = []
    var screenshots: [Bool] = []
    var durations: [Double] = []
    var favorites: [Bool] = []
    /// Shown as an edit of its original, which Photos keeps with it.
    var edited: [Bool] = []
    /// Where each was taken, in degrees; NaN where it doesn't say.
    var latitudes: [Double] = []
    var longitudes: [Double] = []

    mutating func add(_ asset: PHAsset) {
      ids.append(asset.localIdentifier)
      created.append((asset.creationDate?.timeIntervalSince1970 ?? 0) * 1000)
      modified.append((asset.modificationDate?.timeIntervalSince1970 ?? 0) * 1000)
      widths.append(asset.pixelWidth)
      heights.append(asset.pixelHeight)
      videos.append(asset.mediaType == .video)
      lives.append(asset.mediaSubtypes.contains(.photoLive))
      screenshots.append(asset.mediaSubtypes.contains(.photoScreenshot))
      durations.append(asset.mediaType == .video ? asset.duration * 1000 : 0)
      favorites.append(asset.isFavorite)
      edited.append(asset.hasAdjustments)
      let place = asset.location.map(\.coordinate)
      latitudes.append(place.map(\.latitude) ?? .nan)
      longitudes.append(place.map(\.longitude) ?? .nan)
    }

    func result(token: String?, reset: Bool, deleted: [String]) -> [String: Any] {
      var result: [String: Any] = [
        "reset": reset,
        "ids": ids,
        "created": created,
        "modified": modified,
        "widths": widths,
        "heights": heights,
        "videos": videos,
        "lives": lives,
        "screenshots": screenshots,
        "durations": durations,
        "favorites": favorites,
        "edited": edited,
        "latitudes": latitudes,
        "longitudes": longitudes,
        "deleted": deleted,
      ]
      if let token {
        result["token"] = token
      }
      return result
    }
  }
}
