import CoreGraphics
import Foundation
import ImageIO
import Photos

/// A photo opened for editing: what the photo library hands over to edit, smaller copies of it to
/// draw with, and the edit it was last saved with where that was Imagery's.
final class EditBase {
  /// Kept for as long as the photo is open: the file it names is the library's to take back.
  let input: PHContentEditingInput
  /// Upright, as large as the screen can show. Never drawn on: every picture is made of a copy.
  let preview: EditMath.Picture
  /// Half that size, to draw while a control is moving.
  let quick: EditMath.Picture
  /// The photo's own longer side in its pixels: a copy is drawn as the photo will look at its size.
  let longSide: Double
  /// What Auto makes of the photo: as its last edit had it, where that had any.
  let levels: EditMath.Levels
  let edit: PhotoEdit?
  /// Already edited, by Imagery or not: there is an original to go back to.
  let edited: Bool
  /// What was handed over is another app's edit as a picture, not the original.
  let over: Bool

  var size: CGSize {
    CGSize(width: preview.width, height: preview.height)
  }

  init(input: PHContentEditingInput, preview: EditMath.Picture, quick: EditMath.Picture, longSide: Double, levels: EditMath.Levels, edit: PhotoEdit?, edited: Bool, over: Bool) {
    self.input = input
    self.preview = preview
    self.quick = quick
    self.longSide = longSide
    self.levels = levels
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
  private static let previewSide = 2048
  /// The side of the copy Auto is worked out from, here and when saving.
  private static let autoSide = 256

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

  /// What Auto makes of the photo, from a small copy of it: the same answer whenever it is asked.
  private static func auto(_ source: CGImageSource) -> EditMath.Levels? {
    EditRenderer.copy(source, side: autoSide).flatMap { EditRenderer.pixels($0) }.map(EditMath.autoLevels)
  }

  static func open(_ localID: String) async throws -> EditBase {
    let asset = try photo(localID)
    let input = try await request(asset)
    guard let url = input.fullSizeImageURL, let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let size = EditRenderer.size(source),
      let copy = EditRenderer.copy(source, side: previewSide),
      let preview = EditRenderer.pixels(copy),
      let quick = EditRenderer.pixels(copy, width: max(1, (copy.width + 1) / 2), height: max(1, (copy.height + 1) / 2))
    else {
      throw EditFailure("The photo couldn't be read.")
    }
    var edit = input.adjustmentData.flatMap(reads)
    guard let levels = edit?.levels ?? auto(source) else {
      throw EditFailure("The photo couldn't be read.")
    }
    // The levels are the photo's, not the screen's: the screen hands an edit back without them.
    edit?.levels = nil
    return EditBase(
      input: input,
      preview: preview,
      quick: quick,
      longSide: Double(max(size.width, size.height)),
      levels: levels,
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
    guard let url = input.fullSizeImageURL, let source = CGImageSourceCreateWithURL(url as CFURL, nil), let size = EditRenderer.size(source) else {
      throw EditFailure("The photo couldn't be read.")
    }
    let last = input.adjustmentData.flatMap(reads)
    var edit = PhotoEdit(dictionary)
    edit.over = last == nil && asset.hasAdjustments
    // The editor showed Auto as the photo's last edit had it, where that had any.
    edit.levels = edit.amount("auto") > 0 ? last?.levels ?? auto(source) : nil

    let output = PHContentEditingOutput(contentEditingInput: input)
    output.adjustmentData = PHAdjustmentData(
      formatIdentifier: PhotoEdit.formatIdentifier,
      formatVersion: PhotoEdit.formatVersion,
      data: try JSONSerialization.data(withJSONObject: edit.dictionary)
    )
    let written = EditRenderer.queue.sync { () -> Bool in
      // The whole photo, upright. Its decoded copy is let go of before the edit is drawn: a large
      // photo is held several times over as it is.
      let whole = EditRenderer.copy(source, side: max(size.width, size.height)).flatMap { EditRenderer.pixels($0) }
      guard let whole else {
        return false
      }
      return EditRenderer.write(EditMath.rendered(whole, edit.math, edit.levels ?? EditMath.Levels()), to: output.renderedContentURL, like: source)
    }
    guard written else {
      throw EditFailure("The edit couldn't be drawn.")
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
