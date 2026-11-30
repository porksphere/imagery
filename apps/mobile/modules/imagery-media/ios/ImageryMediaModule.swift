import CryptoKit
import ExpoModulesCore
import Photos

public class ImageryMediaModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryMedia")

    AsyncFunction("exportAsset") { (localIdentifier: String) async throws -> [String: Any] in
      try await exportAsset(localIdentifier)
    }

    AsyncFunction("uploadPart") { (url: String, token: String, path: String, offset: Int, length: Int) async throws -> Int in
      try await uploadPart(url: url, token: token, path: path, offset: offset, length: length)
    }

    Function("remove") { (path: String) in
      try? FileManager.default.removeItem(atPath: path)
    }

    View(GridSnapshotView.self) {
      Prop("capture") { (view: GridSnapshotView, capture: Int) in
        view.capture(capture)
      }
    }
  }
}

/// A still picture of the grid's list, taken the moment a pinch starts, for the pinch to scale in
/// the list's place: instant and identical, where drawing the tiles again waits on their pictures,
/// and the list itself is never scaled. Each new `capture` number takes a new picture; 0 lets it go.
final class GridSnapshotView: ExpoView {
  private var requested = 0
  private var taken = 0
  private var picture: UIView?

  // The prop can arrive before the view is in the window, with no list beside it yet; the picture
  // is then taken as it arrives there, still before the frame in which the list steps aside is drawn.
  func capture(_ request: Int) {
    requested = request
    take()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    take()
  }

  private func take() {
    guard requested != taken, window != nil else {
      return
    }
    taken = requested
    picture?.removeFromSuperview()
    picture = nil
    guard requested > 0, let list = gridList(), let shot = list.snapshotView(afterScreenUpdates: false) else {
      return
    }
    shot.frame = list.convert(list.bounds, to: self)
    addSubview(shot)
    picture = shot
  }

  /// The list this view sits over: the largest scroll view near it, outside it.
  private func gridList() -> UIScrollView? {
    var ancestor = superview
    for _ in 0..<4 {
      guard let root = ancestor else {
        return nil
      }
      var queue = root.subviews.filter { $0 !== self }
      while !queue.isEmpty {
        let view = queue.removeFirst()
        if view === self || view.isDescendant(of: self) {
          continue
        }
        if let scroll = view as? UIScrollView, scroll.bounds.width >= bounds.width / 2, scroll.bounds.height >= bounds.height / 2 {
          return scroll
        }
        queue.append(contentsOf: view.subviews)
      }
      ancestor = root.superview
    }
    return nil
  }
}

private func failure(_ message: String) -> NSError {
  NSError(domain: "ImageryMedia", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

/// Every file of an asset the server keeps, in the roles the upload names them by: the original,
/// a Live Photo's video, the edited rendition and the adjustments that made it. The original is
/// what an asset is known by everywhere, so a photo edited since it was backed up still matches.
private func exportAsset(_ localIdentifier: String) async throws -> [String: Any] {
  guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
    throw failure("The photo is no longer in the library.")
  }
  let resources = PHAssetResource.assetResources(for: asset)
  guard let original = resources.first(where: { $0.type == .photo })
    ?? resources.first(where: { $0.type == .video })
    ?? resources.first(where: { $0.type == .audio })
  else {
    throw failure("The photo has no original to back up.")
  }
  var chosen: [(String, PHAssetResource)] = [("original", original)]
  if let paired = resources.first(where: { $0.type == .pairedVideo }) {
    chosen.append(("paired_video", paired))
  }
  if let rendition = resources.first(where: { $0.type == .fullSizePhoto || $0.type == .fullSizeVideo }) {
    chosen.append(("rendition", rendition))
  }
  if let adjustments = resources.first(where: { $0.type == .adjustmentData }) {
    chosen.append(("adjustments", adjustments))
  }

  let directory = FileManager.default.temporaryDirectory.appendingPathComponent("backup", isDirectory: true)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  var files: [[String: Any]] = []
  do {
    for (role, resource) in chosen {
      let name = resource.originalFilename.replacingOccurrences(of: "/", with: "_")
      let url = directory.appendingPathComponent("\(UUID().uuidString)-\(name)")
      let (size, checksum) = try await write(resource, to: url)
      files.append(["role": role, "name": name, "path": url.path, "size": size, "checksum": checksum])
    }
  } catch {
    for file in files {
      if let path = file["path"] as? String {
        try? FileManager.default.removeItem(atPath: path)
      }
    }
    throw error
  }
  var result: [String: Any] = ["files": files]
  if let date = asset.creationDate {
    result["takenAt"] = Int(date.timeIntervalSince1970 * 1000)
  }
  return result
}

/// Streams a resource to a file and hashes it on the way, so a large video is read once. With
/// iCloud's Optimize Storage the original may not be on the phone, and this downloads it first.
private func write(_ resource: PHAssetResource, to url: URL) async throws -> (Int, String) {
  guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
    throw failure("Couldn't make a file to export the photo to.")
  }
  let handle = try FileHandle(forWritingTo: url)
  defer { try? handle.close() }
  let options = PHAssetResourceRequestOptions()
  options.isNetworkAccessAllowed = true
  let state = HashState()
  return try await withCheckedThrowingContinuation { continuation in
    PHAssetResourceManager.default().requestData(
      for: resource,
      options: options,
      dataReceivedHandler: { data in
        guard state.writeError == nil else {
          return
        }
        do {
          try handle.write(contentsOf: data)
          state.hasher.update(data: data)
          state.size += data.count
        } catch {
          state.writeError = error
        }
      },
      completionHandler: { error in
        if let error {
          continuation.resume(throwing: error)
        } else if let writeError = state.writeError {
          continuation.resume(throwing: writeError)
        } else {
          let digest = state.hasher.finalize().map { String(format: "%02x", $0) }.joined()
          continuation.resume(returning: (state.size, digest))
        }
      }
    )
  }
}

/// PhotoKit calls the data handler on one queue of its own, one chunk at a time.
private final class HashState {
  var hasher = SHA256()
  var size = 0
  var writeError: Error?
}

/// One part of an upload: a slice of the file at its offset, sent as the part's body.
private func uploadPart(url: String, token: String, path: String, offset: Int, length: Int) async throws -> Int {
  guard let target = URL(string: url) else {
    throw failure("The server's address isn't a URL.")
  }
  let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
  defer { try? handle.close() }
  try handle.seek(toOffset: UInt64(offset))
  let body = try handle.read(upToCount: length) ?? Data()
  var request = URLRequest(url: target)
  request.httpMethod = "PUT"
  request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
  request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
  let (_, response) = try await URLSession.shared.upload(for: request, from: body)
  return (response as? HTTPURLResponse)?.statusCode ?? 0
}
