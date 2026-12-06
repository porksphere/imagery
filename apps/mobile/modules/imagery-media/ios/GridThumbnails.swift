import Photos
import UIKit

/// Runs UI work on the main thread: inline when already there, as PhotoKit's first, cached answer
/// to an image request often is, so a tile shows its picture in the frame it is drawn.
func onMain(_ work: @escaping () -> Void) {
  if Thread.isMainThread {
    work()
  } else {
    DispatchQueue.main.async(execute: work)
  }
}

/// A thumbnail on its way: from PhotoKit, or from the server for a photo that isn't on the phone.
enum GridRequest {
  case photo(PHImageRequestID)
  case remote(URLSessionTask)
}

/// The grid's pictures. Each asset's sharpest thumbnail so far is kept, so a tile drawn again at
/// another density, or by the pinch's other densities, shows a picture at once and sharpens after.
/// A photo only on the server (`imagery://<asset id>?v=<version>`) is fetched from it, through a
/// disk cache, with the session's token.
final class GridThumbnails {
  static let remotePrefix = "imagery://"

  static func isRemote(_ identifier: String) -> Bool {
    identifier.hasPrefix(remotePrefix)
  }

  /// The server the grid reaches for photos that are only there.
  var server: (url: String, token: String)?
  private lazy var remoteSession: URLSession = {
    let configuration = URLSessionConfiguration.default
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("imagery-thumbnails", isDirectory: true)
    configuration.urlCache = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 512 * 1024 * 1024, directory: caches)
    configuration.requestCachePolicy = .returnCacheDataElseLoad
    configuration.httpMaximumConnectionsPerHost = 6
    return URLSession(configuration: configuration)
  }()

  private let manager = PHCachingImageManager()
  private var assets: [String: PHAsset] = [:]
  private let cache = NSCache<NSString, UIImage>()
  private let options: PHImageRequestOptions = {
    let options = PHImageRequestOptions()
    options.deliveryMode = .opportunistic
    options.resizeMode = .fast
    options.isNetworkAccessAllowed = true
    return options
  }()

  init() {
    cache.totalCostLimit = 160 * 1024 * 1024
  }

  /// Looks the identifiers up in PhotoKit off the main thread; tiles drawn before it finishes look
  /// their own asset up as they need it.
  func index(_ identifiers: [String]) {
    let missing = identifiers.filter { !Self.isRemote($0) && assets[$0] == nil }
    guard !missing.isEmpty else {
      return
    }
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var found: [String: PHAsset] = [:]
      let result = PHAsset.fetchAssets(withLocalIdentifiers: missing, options: nil)
      found.reserveCapacity(result.count)
      result.enumerateObjects { asset, _, _ in
        found[asset.localIdentifier] = asset
      }
      DispatchQueue.main.async {
        self?.assets.merge(found) { _, new in new }
      }
    }
  }

  func asset(_ identifier: String) -> PHAsset? {
    if Self.isRemote(identifier) {
      return nil
    }
    if let hit = assets[identifier] {
      return hit
    }
    let found = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject
    if let found {
      assets[identifier] = found
    }
    return found
  }

  func cached(_ identifier: String) -> UIImage? {
    cache.object(forKey: identifier as NSString)
  }

  /// The photo's picture has changed (an edit, or one taken off): what is held of it is the old one.
  func forget(_ identifier: String) {
    assets[identifier] = nil
    cache.removeObject(forKey: identifier as NSString)
  }

  private let placeholders = NSCache<NSString, UIImage>()

  /// The blurred picture a ThumbHash holds, painted until the thumbnail arrives.
  func placeholder(_ thumbhash: String) -> UIImage? {
    let key = thumbhash as NSString
    if let hit = placeholders.object(forKey: key) {
      return hit
    }
    guard let bytes = Data(base64Encoded: thumbhash), let decoded = ThumbHash.decode([UInt8](bytes)),
      let provider = CGDataProvider(data: Data(decoded.rgba) as CFData),
      let image = CGImage(
        width: decoded.width,
        height: decoded.height,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: decoded.width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
        provider: provider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
      )
    else {
      return nil
    }
    let placeholder = UIImage(cgImage: image)
    placeholders.setObject(placeholder, forKey: key)
    return placeholder
  }

  /// The picture is sharp enough when its shorter side covers the tile's.
  /// The short side of the server's thumbnails; a tile wider than that, a photo a row, is drawn
  /// from its preview instead.
  static let remoteThumbnailSide: CGFloat = 400

  static func remoteKind(pixels: CGFloat) -> String {
    pixels > remoteThumbnailSide * 1.1 ? "preview" : "thumbnail"
  }

  static func sharpness(_ image: UIImage) -> CGFloat {
    min(image.size.width, image.size.height) * image.scale
  }

  private func remember(_ identifier: String, _ image: UIImage) {
    let key = identifier as NSString
    if let current = cache.object(forKey: key), Self.sharpness(current) >= Self.sharpness(image) {
      return
    }
    let cost = Int(image.size.width * image.scale * image.size.height * image.scale * 4)
    cache.setObject(image, forKey: key, cost: cost)
  }

  /// Asks PhotoKit for the asset's picture at least `pixels` on its shorter side; each answer, the
  /// quick one first and the sharp one after, is kept and handed to `deliver` on the main thread.
  func request(_ identifier: String, pixels: CGFloat, _ deliver: @escaping (UIImage?, Bool) -> Void) -> GridRequest? {
    if Self.isRemote(identifier) {
      guard let url = remoteURL(identifier, kind: Self.remoteKind(pixels: pixels)) else {
        return nil
      }
      let task = fetchRemote(url) { [weak self] image in
        if let image {
          self?.remember(identifier, image)
        }
        deliver(image, true)
      }
      return task.map { GridRequest.remote($0) }
    }
    guard let asset = asset(identifier) else {
      return nil
    }
    let size = CGSize(width: pixels, height: pixels)
    let id = manager.requestImage(for: asset, targetSize: size, contentMode: .aspectFill, options: options) { [weak self] image, info in
      let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
      onMain {
        if let image {
          self?.remember(identifier, image)
        }
        deliver(image, !degraded)
      }
    }
    return .photo(id)
  }

  private var warming = Set<String>()

  /// Fetches small thumbnails for photos not already held, into the same cache the tiles draw from.
  /// Photos only on the server are left to their ThumbHashes.
  func warm(_ identifiers: [String], pixels: CGFloat) {
    for identifier in identifiers where !Self.isRemote(identifier) && cached(identifier) == nil && !warming.contains(identifier) {
      warming.insert(identifier)
      _ = request(identifier, pixels: pixels) { [weak self] _, final in
        if final {
          self?.warming.remove(identifier)
        }
      }
    }
  }

  func cancel(_ request: GridRequest) {
    switch request {
    case .photo(let id):
      manager.cancelImageRequest(id)
    case .remote(let task):
      task.cancel()
    }
  }

  /// `imagery://<asset id>?v=<version>` as the URL of one of its derivatives on the server.
  func remoteURL(_ identifier: String, kind: String) -> URL? {
    guard let server, Self.isRemote(identifier) else {
      return nil
    }
    let parts = identifier.dropFirst(Self.remotePrefix.count).split(separator: "?", maxSplits: 1)
    guard let id = parts.first else {
      return nil
    }
    let query = parts.count > 1 ? "?\(parts[1])" : ""
    return URL(string: "\(server.url)/api/assets/\(id)/\(kind)\(query)")
  }

  /// Fetches and decodes a picture off the main thread; `deliver` gets it, or nil, on the main thread.
  private func fetchRemote(_ url: URL, _ deliver: @escaping (UIImage?) -> Void) -> URLSessionTask? {
    guard let server else {
      return nil
    }
    var request = URLRequest(url: url)
    request.setValue("Bearer \(server.token)", forHTTPHeaderField: "Authorization")
    let task = remoteSession.dataTask(with: request) { data, response, _ in
      let ok = (response as? HTTPURLResponse)?.statusCode == 200
      let image = ok ? data.flatMap { UIImage(data: $0)?.preparingForDisplay() } : nil
      DispatchQueue.main.async {
        deliver(image)
      }
    }
    task.resume()
    return task
  }

  func startCaching(_ identifiers: [String], pixels: CGFloat) {
    let found = identifiers.compactMap { assets[$0] }
    guard !found.isEmpty else {
      return
    }
    manager.startCachingImages(for: found, targetSize: CGSize(width: pixels, height: pixels), contentMode: .aspectFill, options: options)
  }

  func stopCaching(_ identifiers: [String], pixels: CGFloat) {
    let found = identifiers.compactMap { assets[$0] }
    guard !found.isEmpty else {
      return
    }
    manager.stopCachingImages(for: found, targetSize: CGSize(width: pixels, height: pixels), contentMode: .aspectFill, options: options)
  }

  /// A larger picture for the long-press preview.
  func requestLarge(_ identifier: String, size: CGSize, _ deliver: @escaping (UIImage) -> Void) {
    if Self.isRemote(identifier) {
      if let url = remoteURL(identifier, kind: "preview") {
        _ = fetchRemote(url) { image in
          if let image {
            deliver(image)
          }
        }
      }
      return
    }
    guard let asset = asset(identifier) else {
      return
    }
    let large = PHImageRequestOptions()
    large.deliveryMode = .opportunistic
    large.resizeMode = .fast
    large.isNetworkAccessAllowed = true
    manager.requestImage(for: asset, targetSize: size, contentMode: .aspectFill, options: large) { image, _ in
      guard let image else {
        return
      }
      onMain {
        deliver(image)
      }
    }
  }
}

/// What a tile shows: the asset, its badges, and how it is drawn at its density.
struct TileContent {
  var id: String
  var localID: String
  var favorite: Bool
  var duration: String
  var radius: CGFloat
  var fit: Bool
  var pixels: CGFloat
  /** A photo only on the server: its ThumbHash, painted until the thumbnail arrives. */
  var thumbhash: String? = nil
  /** Where its backup is, while it has one to do: "queued", "uploading" or "failed". */
  var backup: String? = nil
  /** Words along its foot, which they have to themselves: in the trash, the days it has left. */
  var note: String = ""
}

/// One tile, in the grid and in the pinch's other densities alike, so the two draw the same.
/// The picture is the layer's own contents: a pinch draws hundreds of these at once.
final class TileView: UIView {
  private static let placeholder = UIColor.systemGray5
  private(set) var content: TileContent?
  private weak var thumbnails: GridThumbnails?
  private var picture: UIImage?
  private var request: GridRequest?
  private var requestToken = 0
  private var waiting = false
  private var requestedPixels: CGFloat = 0
  private var heart: UIImageView?
  private var durationLabel: UILabel?
  private var noteLabel: UILabel?
  private var check: UIImageView?
  private var cloud: UIImageView?
  private var selecting = false
  private var selected = false
  private var roomy = true

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = Self.placeholder
    layer.cornerCurve = .continuous
    layer.masksToBounds = true
    layer.contentsGravity = .resizeAspectFill
    isUserInteractionEnabled = false
    roomy = frame.width >= Self.badgeWidth
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  /// Badges are left off tiles too small to hold them, as Photos leaves them off its dense grids.
  private static let badgeWidth: CGFloat = 60

  func show(_ next: TileContent, thumbnails: GridThumbnails) {
    let samePicture = content?.localID == next.localID
    content = next
    self.thumbnails = thumbnails
    layer.cornerRadius = next.radius
    layer.contentsGravity = next.fit ? .resizeAspect : .resizeAspectFill
    if samePicture {
      if let cached = thumbnails.cached(next.localID) {
        setPicture(cached)
      }
    } else {
      cancelRequest()
      picture = nil
      layer.contents = nil
      backgroundColor = Self.placeholder
      if let cached = thumbnails.cached(next.localID) {
        setPicture(cached)
      } else if let hash = next.thumbhash, let placeholder = thumbnails.placeholder(hash) {
        // Not the picture: anything that arrives replaces it.
        layer.contents = placeholder.cgImage
      }
    }
    let have = picture.map(GridThumbnails.sharpness) ?? 0
    // The server has a thumbnail and a preview: once the one a tile this size asks for is up,
    // there is nothing sharper to ask for.
    let remote = GridThumbnails.isRemote(next.localID)
    let wanted = remote
      ? (GridThumbnails.remoteKind(pixels: next.pixels) == "preview" ? GridThumbnails.remoteThumbnailSide + 1 : 1)
      : next.pixels * 0.9
    if have < wanted && !(waiting && requestedPixels >= wanted) {
      cancelRequest()
      requestToken += 1
      let token = requestToken
      let id = next.localID
      waiting = true
      requestedPixels = next.pixels
      let sent = thumbnails.request(id, pixels: next.pixels) { [weak self] image, final in
        guard let self, self.requestToken == token else {
          return
        }
        self.setPicture(image)
        if final {
          self.waiting = false
          self.request = nil
        }
      }
      if waiting && requestToken == token {
        request = sent
      }
    }
    updateBadges()
  }

  /// A quick, softer answer arriving after a sharper picture is already up is left out.
  /// A failed request (nil) leaves what is shown, and a sharper picture is never replaced by a softer one.
  private func setPicture(_ image: UIImage?) {
    guard let image else {
      return
    }
    if let picture, GridThumbnails.sharpness(picture) > GridThumbnails.sharpness(image) {
      return
    }
    picture = image
    layer.contents = image.cgImage
    backgroundColor = content?.fit == true ? .clear : Self.placeholder
  }

  private func cancelRequest() {
    if let request {
      thumbnails?.cancel(request)
    }
    request = nil
    waiting = false
    requestToken += 1
  }

  func reset() {
    cancelRequest()
    content = nil
    picture = nil
    layer.contents = nil
    backgroundColor = Self.placeholder
    selecting = false
    selected = false
    updateBadges()
  }

  func setSelecting(_ selecting: Bool, selected: Bool) {
    guard selecting != self.selecting || selected != self.selected else {
      return
    }
    self.selecting = selecting
    self.selected = selected
    updateBadges()
  }

  private func updateBadges() {
    let note = roomy ? (content?.note ?? "") : ""
    let favorite = roomy && content?.favorite == true && note.isEmpty
    if favorite && heart == nil {
      let view = UIImageView(image: UIImage(systemName: "heart.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)))
      view.tintColor = .white
      Self.shadow(view.layer)
      addSubview(view)
      heart = view
    }
    heart?.isHidden = !favorite

    if !note.isEmpty && noteLabel == nil {
      let label = UILabel()
      label.font = .systemFont(ofSize: 12, weight: .semibold)
      label.textColor = .white
      Self.shadow(label.layer)
      addSubview(label)
      noteLabel = label
    }
    noteLabel?.text = note

    let duration = roomy && !selecting && note.isEmpty ? (content?.duration ?? "") : ""
    if !duration.isEmpty && durationLabel == nil {
      let label = UILabel()
      label.font = .systemFont(ofSize: 12, weight: .semibold)
      label.textColor = .white
      Self.shadow(label.layer)
      addSubview(label)
      durationLabel = label
    }
    durationLabel?.text = duration
    durationLabel?.isHidden = duration.isEmpty

    // A photo waiting to back up, going up, or that couldn't: a cloud at the top right.
    let backup = roomy ? content?.backup : nil
    if backup != nil && cloud == nil {
      let view = UIImageView()
      view.tintColor = .white
      Self.shadow(view.layer)
      addSubview(view)
      cloud = view
    }
    if let cloud {
      cloud.isHidden = backup == nil
      let config = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
      switch backup {
      case "uploading":
        cloud.image = UIImage(systemName: "icloud.and.arrow.up.fill", withConfiguration: config)
        cloud.alpha = 1
      case "failed":
        cloud.image = UIImage(systemName: "exclamationmark.icloud.fill", withConfiguration: config)
        cloud.alpha = 1
      default:
        cloud.image = UIImage(systemName: "icloud.and.arrow.up", withConfiguration: config)
        cloud.alpha = 0.85
      }
    }

    if selecting && check == nil {
      let view = UIImageView()
      view.tintColor = .white
      Self.shadow(view.layer)
      addSubview(view)
      check = view
    }
    if let check {
      check.isHidden = !selecting
      let config = UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
      check.image = selected
        ? UIImage(systemName: "checkmark.circle.fill", withConfiguration: config.applying(UIImage.SymbolConfiguration(paletteColors: [.white, .systemBlue])))
        : UIImage(systemName: "circle", withConfiguration: config)
    }
    setNeedsLayout()
  }

  private static func shadow(_ layer: CALayer) {
    layer.shadowColor = UIColor.black.cgColor
    layer.shadowOpacity = 0.4
    layer.shadowRadius = 2
    layer.shadowOffset = CGSize(width: 0, height: 1)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let fits = bounds.width >= Self.badgeWidth
    if fits != roomy {
      roomy = fits
      updateBadges()
    }
    if let heart {
      heart.sizeToFit()
      heart.frame.origin = CGPoint(x: 6, y: bounds.height - heart.frame.height - 6)
    }
    if let durationLabel {
      durationLabel.sizeToFit()
      durationLabel.frame.origin = CGPoint(
        x: bounds.width - durationLabel.frame.width - 6,
        y: bounds.height - durationLabel.frame.height - 4
      )
    }
    if let noteLabel {
      noteLabel.sizeToFit()
      noteLabel.frame.origin = CGPoint(
        x: ((bounds.width - noteLabel.frame.width) / 2).rounded(),
        y: bounds.height - noteLabel.frame.height - 4
      )
      // Select's circle has the corner: on a tile too narrow for both, the words give way.
      let crowded = selecting && noteLabel.frame.maxX > bounds.width - 30
      noteLabel.isHidden = (noteLabel.text ?? "").isEmpty || crowded
    }
    if let check {
      check.sizeToFit()
      check.frame.origin = CGPoint(x: bounds.width - check.frame.width - 6, y: bounds.height - check.frame.height - 6)
    }
    if let cloud {
      cloud.sizeToFit()
      cloud.frame.origin = CGPoint(x: bounds.width - cloud.frame.width - 6, y: 6)
    }
  }
}

final class GridCell: UICollectionViewCell {
  static let reuse = "tile"
  let tile = TileView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    tile.frame = contentView.bounds
    tile.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    contentView.addSubview(tile)
    isAccessibilityElement = true
    accessibilityTraits = .image
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    tile.reset()
    alpha = 1
  }
}
