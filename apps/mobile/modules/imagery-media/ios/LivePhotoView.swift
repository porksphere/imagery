import ExpoModulesCore
import Photos
import PhotosUI

public class ImageryLivePhotoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ImageryLivePhoto")

    View(LivePhotoView.self) {
      Events("onReady")

      Prop("assetId") { (view: LivePhotoView, value: String?) in
        view.assetID = value
      }
      Prop("active") { (view: LivePhotoView, value: Bool) in
        view.active = value
      }
      Prop("playToken") { (view: LivePhotoView, value: Int) in
        view.playToken = value
      }
    }
  }
}

/// A Live Photo in the viewer: PhotoKit's own player, which plays it while it is held, as Photos
/// does, plays a moment of it (the hint) when the viewer comes to it, and plays it whole when told.
final class LivePhotoView: ExpoView {
  let onReady = EventDispatcher()
  private let player = PHLivePhotoView()
  private var request: PHImageRequestID?
  private var requestedSize: CGSize = .zero
  private var hinted = false

  var assetID: String? {
    didSet {
      if assetID != oldValue {
        player.livePhoto = nil
        hinted = false
        requestedSize = .zero
        setNeedsLayout()
      }
    }
  }
  var active = false {
    didSet {
      if active && !oldValue {
        hint()
      } else if !active {
        player.stopPlayback()
        hinted = false
      }
    }
  }
  var playToken = 0 {
    didSet {
      if playToken != oldValue, playToken > 0, player.livePhoto != nil {
        player.startPlayback(with: .full)
      }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    player.contentMode = .scaleAspectFit
    player.backgroundColor = .clear
    addSubview(player)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    player.frame = bounds
    if bounds.width > 0, bounds.height > 0, requestedSize != bounds.size {
      load()
    }
  }

  private func load() {
    guard let assetID, let asset = PHAsset.fetchAssets(withLocalIdentifiers: [assetID], options: nil).firstObject else {
      return
    }
    if let request {
      PHImageManager.default().cancelImageRequest(request)
    }
    requestedSize = bounds.size
    let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : 3
    let options = PHLivePhotoRequestOptions()
    options.isNetworkAccessAllowed = true
    options.deliveryMode = .opportunistic
    let size = CGSize(width: bounds.width * scale, height: bounds.height * scale)
    let id = assetID
    request = PHImageManager.default().requestLivePhoto(for: asset, targetSize: size, contentMode: .aspectFit, options: options) { [weak self] live, info in
      let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
      DispatchQueue.main.async {
        guard let self, self.assetID == id, let live else {
          return
        }
        self.player.livePhoto = live
        if !degraded {
          self.onReady([:])
          if self.active {
            self.hint()
          }
        }
      }
    }
  }

  private func hint() {
    guard !hinted, player.livePhoto != nil else {
      return
    }
    hinted = true
    player.startPlayback(with: .hint)
  }
}
