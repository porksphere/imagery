import Foundation
import Photos

/// Saves a photo only on the server back into this iPhone's photo library: its original, as the
/// server holds it, and a Live Photo's video with it, so it comes back as a Live Photo; taken when
/// the server says it was, so the timeline knows it for the server's copy and shows it once.
enum SaveToLibrary {
  struct Failed: LocalizedError {
    let errorDescription: String?
  }

  static func save(originalURL: String, pairedURL: String?, token: String, created: Double, video: Bool) async throws -> String? {
    let original = try await download(originalURL, token: token)
    var paired: URL?
    if let pairedURL {
      paired = try? await download(pairedURL, token: token)
    }
    defer {
      try? FileManager.default.removeItem(at: original.deletingLastPathComponent())
      if let paired {
        try? FileManager.default.removeItem(at: paired.deletingLastPathComponent())
      }
    }
    var identifier: String?
    try await PHPhotoLibrary.shared().performChanges {
      let request = PHAssetCreationRequest.forAsset()
      request.addResource(with: video ? .video : .photo, fileURL: original, options: nil)
      if let paired {
        request.addResource(with: .pairedVideo, fileURL: paired, options: nil)
      }
      if created > 0 {
        request.creationDate = Date(timeIntervalSince1970: created / 1000)
      }
      identifier = request.placeholderForCreatedAsset?.localIdentifier
    }
    return identifier
  }

  /// A file from the server, under the name it gives it, so Photos can tell what kind it is.
  private static func download(_ address: String, token: String) async throws -> URL {
    guard let url = URL(string: address) else {
      throw Failed(errorDescription: "The server's address isn't one this iPhone can use.")
    }
    var request = URLRequest(url: url)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (temporary, response) = try await URLSession.shared.download(for: request)
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      try? FileManager.default.removeItem(at: temporary)
      throw Failed(errorDescription: "The server didn't send the photo.")
    }
    let name = response.suggestedFilename ?? url.lastPathComponent
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = folder.appendingPathComponent(name)
    try FileManager.default.moveItem(at: temporary, to: destination)
    return destination
  }
}
