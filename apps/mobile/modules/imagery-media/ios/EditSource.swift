import CoreImage
import Foundation
import ImageIO
import Photos

/// A photo opened for editing: what the photo library hands over to edit, small copies of it to
/// draw with, and the edit it was last saved with where that was Imagery's.
final class EditBase {
  /// Kept for as long as the photo is open: the file it names is the library's to take back.
  let input: PHContentEditingInput
  /// Upright, as large as the screen can show.
  let preview: CIImage
  let small: CIImage
  let auto: [CIFilter]
  let edit: PhotoEdit?
  /// Already edited, by Imagery or not: there is an original to go back to.
  let edited: Bool
  /// What was handed over is another app's edit as a picture, not the original.
  let over: Bool

  var size: CGSize {
    preview.extent.size
  }

  init(input: PHContentEditingInput, preview: CIImage, small: CIImage, auto: [CIFilter], edit: PhotoEdit?, edited: Bool, over: Bool) {
    self.input = input
    self.preview = preview
    self.small = small
    self.auto = auto
    self.edit = edit
    self.edited = edited
    self.over = over
  }

  private static var current: (id: String, task: Task<EditBase, Error>)?

  /// The photo, opened once however many views draw it. Asked from the main thread.
  static func shared(_ localID: String) -> Task<EditBase, Error> {
    if let current, current.id == localID {
      return current.task
    }
    let task = Task.detached(priority: .userInitiated) {
      try await EditSource.open(localID)
    }
    current = (localID, task)
    return task
  }

  static func forget(_ localID: String) {
    if current?.id == localID {
      current = nil
    }
  }
}

enum EditSource {
  /// Posted on the main thread when a photo's picture has changed, with its `id`.
  static let changed = Notification.Name("ImageryPhotoEdited")
  private static let previewSide: CGFloat = 2560
  private static let smallSide: CGFloat = 360
  /// The side of the copy Auto is worked out from, here and when saving.
  private static let autoSide: CGFloat = 1024

  private static func photo(_ localID: String) throws -> PHAsset {
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localID], options: nil).firstObject else {
      throw EditFailure("The photo is no longer in the library.")
    }
    guard asset.mediaType == .image else {
      throw EditFailure("Only photos can be edited for now.")
    }
    return asset
  }

  /// Imagery's own edit, made on the original, is the only kind it can take up again.
  private static func reads(_ data: PHAdjustmentData) -> PhotoEdit? {
    guard data.formatIdentifier == PhotoEdit.formatIdentifier, data.formatVersion == PhotoEdit.formatVersion,
      let edit = PhotoEdit(json: data.data), !edit.over
    else {
      return nil
    }
    return edit
  }

  /// What the library hands over to edit: the original with Imagery's edit beside it, or for a
  /// photo another app edited, that edit as a picture.
  private static func request(_ asset: PHAsset) async throws -> PHContentEditingInput {
    let options = PHContentEditingInputRequestOptions()
    options.isNetworkAccessAllowed = true
    options.canHandleAdjustmentData = { data in
      reads(data) != nil
    }
    return try await withCheckedThrowingContinuation { continuation in
      asset.requestContentEditingInput(with: options) { input, info in
        if let input {
          continuation.resume(returning: input)
        } else {
          continuation.resume(throwing: (info[PHContentEditingInputErrorKey] as? Error) ?? EditFailure("The photo couldn't be opened for editing."))
        }
      }
    }
  }

  /// A copy of the picture no longer than `side`, upright.
  private static func copy(_ url: URL, side: CGFloat) -> CIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      return nil
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      return nil
    }
    return CIImage(cgImage: image)
  }

  static func open(_ localID: String) async throws -> EditBase {
    let asset = try photo(localID)
    let input = try await request(asset)
    guard let url = input.fullSizeImageURL, let preview = copy(url, side: previewSide), let small = copy(url, side: smallSide),
      let measured = copy(url, side: autoSide)
    else {
      throw EditFailure("The photo couldn't be read.")
    }
    let edit = input.adjustmentData.flatMap(reads)
    return EditBase(
      input: input,
      preview: preview,
      small: small,
      auto: EditRenderer.autoFilters(for: measured),
      edit: edit,
      edited: asset.hasAdjustments,
      over: edit == nil && asset.hasAdjustments
    )
  }

  /// Saves the edit as the photo's picture, the original kept under it and the edit beside it, as
  /// Photos keeps its own. iOS asks first, each time; false when the answer was no.
  static func save(_ localID: String, edit dictionary: [String: Any]) async throws -> Bool {
    let asset = try photo(localID)
    let input = try await request(asset)
    guard let url = input.fullSizeImageURL, let source = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else {
      throw EditFailure("The photo couldn't be read.")
    }
    var edit = PhotoEdit(dictionary)
    edit.over = input.adjustmentData.flatMap(reads) == nil && asset.hasAdjustments
    let auto = edit.amount("auto") > 0 ? copy(url, side: autoSide).map(EditRenderer.autoFilters(for:)) ?? [] : []

    let output = PHContentEditingOutput(contentEditingInput: input)
    output.adjustmentData = PHAdjustmentData(
      formatIdentifier: PhotoEdit.formatIdentifier,
      formatVersion: PhotoEdit.formatVersion,
      data: try JSONSerialization.data(withJSONObject: edit.dictionary)
    )
    let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
    try EditRenderer.queue.sync {
      try EditRenderer.context.writeJPEGRepresentation(
        of: EditRenderer.output(source, edit: edit, auto: auto),
        to: output.renderedContentURL,
        colorSpace: source.colorSpace ?? EditRenderer.display,
        options: [quality: 0.93]
      )
    }
    return try await change(localID) {
      PHAssetChangeRequest(for: asset).contentEditingOutput = output
    }
  }

  /// Takes every edit off the photo, Imagery's or another app's. iOS asks first.
  static func revert(_ localID: String) async throws -> Bool {
    let asset = try photo(localID)
    return try await change(localID) {
      PHAssetChangeRequest(for: asset).revertAssetContentToOriginal()
    }
  }

  private static func change(_ localID: String, _ work: @escaping () -> Void) async throws -> Bool {
    do {
      try await PHPhotoLibrary.shared().performChanges(work)
    } catch let error as PHPhotosError where error.code == .userCancelled {
      return false
    }
    await MainActor.run {
      EditBase.forget(localID)
      NotificationCenter.default.post(name: changed, object: nil, userInfo: ["id": localID])
    }
    return true
  }
}
