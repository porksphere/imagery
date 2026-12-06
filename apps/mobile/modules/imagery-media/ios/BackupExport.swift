import CryptoKit
import Foundation
import Photos

func failure(_ message: String) -> NSError {
  NSError(domain: "ImageryMedia", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

struct ExportedFile {
  let role: String
  let name: String
  let url: URL
  let size: Int
  let checksum: String
}

struct ExportedAsset {
  let files: [ExportedFile]
  /// The capture time PhotoKit has, milliseconds UTC.
  let takenAt: Int?
  /// Which edit this is, as `editMark` names one; empty for a photo with none.
  let edit: String
  /// When PhotoKit says the photo last changed, milliseconds UTC, read before its files were.
  let modified: Double

  var dictionary: [String: Any] {
    var result: [String: Any] = [
      "files": files.map { ["role": $0.role, "name": $0.name, "path": $0.url.path, "size": $0.size, "checksum": $0.checksum] },
    ]
    if let takenAt {
      result["takenAt"] = takenAt
    }
    return result
  }
}

/// Every file of an asset the server keeps, in the roles the upload names them by: the original,
/// a Live Photo's video, the edited rendition and the adjustments that made it. The original is
/// what an asset is known by everywhere, so a photo edited since it was backed up still matches.
func exportAsset(_ localIdentifier: String, into directory: URL) async throws -> ExportedAsset {
  guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
    throw failure("The photo is no longer in the library.")
  }
  let modified = (asset.modificationDate?.timeIntervalSince1970 ?? 0) * 1000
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

  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  var files: [ExportedFile] = []
  do {
    for (role, resource) in chosen {
      let name = resource.originalFilename.replacingOccurrences(of: "/", with: "_")
      let url = directory.appendingPathComponent("\(UUID().uuidString)-\(name)")
      let (size, checksum) = try await write(resource, to: url)
      files.append(ExportedFile(role: role, name: name, url: url, size: size, checksum: checksum))
    }
  } catch {
    for file in files {
      try? FileManager.default.removeItem(at: file.url)
    }
    throw error
  }
  let takenAt = asset.creationDate.map { Int($0.timeIntervalSince1970 * 1000) }
  let edit = files.first(where: { $0.role == "adjustments" })?.checksum ?? files.first(where: { $0.role == "rendition" })?.checksum ?? ""
  return ExportedAsset(files: files, takenAt: takenAt, edit: edit, modified: modified)
}

/// Which edit a photo has now, without reading the photo: the checksum of the adjustments that
/// made it, a few kilobytes, which every edit writes anew. Empty for a photo with no edit, nil
/// where it can't be told (the photo is gone, or its adjustments are in iCloud and out of reach).
/// `exportAsset` names an edit the same way, so the two can be compared.
func editMark(_ localIdentifier: String) async -> String? {
  guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
    return nil
  }
  let resources = PHAssetResource.assetResources(for: asset)
  guard let adjustments = resources.first(where: { $0.type == .adjustmentData }) else {
    // An edit with no adjustments on record has only its picture to be known by, which is the photo's size to read.
    return resources.contains(where: { $0.type == .fullSizePhoto || $0.type == .fullSizeVideo }) ? nil : ""
  }
  let options = PHAssetResourceRequestOptions()
  options.isNetworkAccessAllowed = true
  let state = HashState()
  return await withCheckedContinuation { continuation in
    PHAssetResourceManager.default().requestData(
      for: adjustments,
      options: options,
      dataReceivedHandler: { data in
        state.hasher.update(data: data)
      },
      completionHandler: { error in
        continuation.resume(returning: error == nil ? state.hasher.finalize().map { String(format: "%02x", $0) }.joined() : nil)
      }
    )
  }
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

