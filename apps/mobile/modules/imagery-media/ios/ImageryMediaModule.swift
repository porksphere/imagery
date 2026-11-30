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

    View(PhotoGridView.self) {
      Events("onOpen", "onToggle", "onMenu", "onLevel")

      Prop("ids") { (view: PhotoGridView, value: [String]) in
        view.ids = value
      }
      Prop("favorites") { (view: PhotoGridView, value: [Bool]) in
        view.favorites = value
      }
      Prop("durations") { (view: PhotoGridView, value: [String]) in
        view.durations = value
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

      OnViewDidUpdateProps { (view: PhotoGridView) in
        view.apply()
      }

      AsyncFunction("tileRect") { (view: PhotoGridView, id: String) -> [String: Double]? in
        view.tileRect(id)
      }
    }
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
