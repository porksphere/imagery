import CoreImage
import UIKit

/// The photo in the editor: drawn with the edit as its controls move, and in Crop the box over it,
/// which is dragged by its edges and corners while the photo is moved and pinched underneath, as
/// in Photos. The screen around it is TypeScript; it hands the edit in and is told of the crop.
final class EditCanvas: UIView {
  enum Mode: String {
    case adjust, filters, crop
    /// A small picture of the edit, filling the view: a filter's tile.
    case thumbnail
  }

  // What the screen asks for. `apply()` takes it up once they are all set.
  var assetID: String?
  /// Nil until the screen has an edit of its own to show: the photo opens with the one it was saved with.
  var wantedEdit: PhotoEdit?
  /// Raised when the screen sets the crop itself (a reset): otherwise the crop is the canvas's,
  /// and the one in `wantedEdit` is only what it was last told.
  var cropToken = 0
  var mode: Mode = .adjust
  /// Width over height the crop is held to; 0 for any.
  var aspect: CGFloat = 0
  /// The room the screen's controls take: the photo is fitted inside.
  var insets: UIEdgeInsets = .zero

  var onReady: (([String: Any]) -> Void)?
  var onCrop: (([String: Any]) -> Void)?
  var onFail: ((String) -> Void)?

  private struct Job: Equatable {
    /// The whole turned photo, for Crop to move under its box; otherwise the edit as it will be saved.
    var whole: Bool
    var edit: PhotoEdit
  }

  private struct Grab: OptionSet {
    let rawValue: Int
    static let left = Grab(rawValue: 1)
    static let right = Grab(rawValue: 2)
    static let top = Grab(rawValue: 4)
    static let bottom = Grab(rawValue: 8)
  }

  private var base: EditBase?
  private var openedID: String?
  private var edit = PhotoEdit()
  /// The crop in the turned photo's pixels, and the one asked for: straightening shrinks the crop
  /// to stay inside the photo, and gives it back as the photo is turned back.
  private var crop = CropGeometry(center: .zero, size: .zero)
  private var wanted = CropGeometry(center: .zero, size: .zero)
  private var appliedToken = 0
  private var appliedAspect: CGFloat = 0

  private var requested: Job?
  private var shown: Job?
  private var rendering = false

  private let picture = UIView()
  private let shades = [UIView(), UIView(), UIView(), UIView()]
  private let frameView = CropFrameView()
  /// Where the crop is on screen.
  private var box: CGRect = .zero
  private var interacting = false

  private var grab: Grab = []
  private var startBox: CGRect = .zero
  private var startCrop = CropGeometry(center: .zero, size: .zero)
  private var startScale: CGFloat = 1
  private var lastBox: CGRect = .zero

  private static let margin: CGFloat = 20
  private static let reach: CGFloat = 30
  private static let least: CGFloat = 64

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = true
    picture.isUserInteractionEnabled = false
    picture.layer.minificationFilter = .trilinear
    addSubview(picture)
    for shade in shades {
      shade.backgroundColor = .black
      shade.isUserInteractionEnabled = false
      addSubview(shade)
    }
    frameView.isHidden = true
    addSubview(frameView)
    let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    pan.maximumNumberOfTouches = 1
    addGestureRecognizer(pan)
    addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:))))
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  private var source: CIImage? {
    mode == .thumbnail ? base?.small : base?.preview
  }

  private var turnedSize: CGSize {
    edit.turned(source?.extent.size ?? .zero)
  }

  // MARK: The edit

  func apply() {
    if assetID != openedID {
      load()
    }
    guard base != nil, let photo = source?.extent.size else {
      return
    }
    var next = wantedEdit ?? edit
    var moved = false
    var animated = false
    if cropToken != appliedToken {
      appliedToken = cropToken
      let bounds = next.turned(photo)
      wanted = CropGeometry(next.crop, in: bounds)
      wanted.moveInside(bounds, angle: next.angle)
      moved = true
      animated = true
    } else if next.flip != edit.flip || next.turns != edit.turns {
      wanted = wanted.moved(from: edit, to: next, photo: photo)
      crop = crop.moved(from: edit, to: next, photo: photo)
      moved = true
    }
    let bounds = next.turned(photo)
    if moved || next.straighten != edit.straighten {
      crop = wanted
      crop.shrinkToFit(in: bounds, angle: next.angle)
      moved = true
    }
    if aspect != appliedAspect {
      appliedAspect = aspect
      if aspect > 0 {
        crop.conform(to: aspect)
        wanted = crop
        moved = true
        animated = true
      }
    }
    next.crop = crop.frame(in: bounds)
    edit = next
    if animated, window != nil, shown?.whole == true {
      UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState]) {
        self.place()
      }
    } else {
      place()
    }
    render()
    if moved {
      report()
    }
  }

  private func load() {
    openedID = assetID
    base = nil
    requested = nil
    shown = nil
    picture.layer.contents = nil
    guard let id = assetID else {
      return
    }
    let opening = EditBase.shared(id)
    Task { @MainActor [weak self] in
      do {
        let base = try await opening.value
        if let self, self.assetID == id {
          self.adopt(base)
        }
      } catch {
        if let self, self.assetID == id {
          self.onFail?(error.localizedDescription)
        }
      }
    }
  }

  private func adopt(_ opened: EditBase) {
    base = opened
    edit = wantedEdit ?? opened.edit ?? PhotoEdit()
    appliedToken = cropToken
    appliedAspect = aspect
    let bounds = turnedSize
    crop = CropGeometry(edit.crop, in: bounds)
    crop.moveInside(bounds, angle: edit.angle)
    wanted = crop
    edit.crop = crop.frame(in: bounds)
    render()
    guard mode != .thumbnail else {
      return
    }
    var payload: [String: Any] = [
      "width": Double(opened.size.width),
      "height": Double(opened.size.height),
      "edited": opened.edited,
      "over": opened.over,
    ]
    if opened.edit != nil {
      payload["edit"] = edit.dictionary
    }
    onReady?(payload)
  }

  private func report() {
    guard mode != .thumbnail, base != nil else {
      return
    }
    onCrop?(PhotoEdit.frame(crop.frame(in: turnedSize)))
  }

  // MARK: The picture

  private func render() {
    guard base != nil else {
      return
    }
    var job = Job(whole: mode == .crop, edit: edit)
    if job.whole {
      // Crop moves the whole photo under its box: nothing of the crop is in the picture.
      job.edit.crop = PhotoEdit().crop
      job.edit.straighten = 0
      job.edit.adjust["vignette"] = nil
    }
    guard job != requested else {
      return
    }
    requested = job
    if !rendering {
      draw(job)
    }
  }

  private func draw(_ job: Job) {
    guard let base, let source else {
      return
    }
    rendering = true
    let id = assetID
    let auto = base.auto
    EditRenderer.queue.async { [weak self] in
      let colored = EditRenderer.colored(source, edit: job.edit, auto: auto)
      let image = job.whole
        ? EditRenderer.turned(colored, edit: job.edit)
        : EditRenderer.finished(EditRenderer.cropped(EditRenderer.turned(colored, edit: job.edit), edit: job.edit), edit: job.edit)
      let drawn = EditRenderer.picture(image)
      DispatchQueue.main.async {
        guard let self else {
          return
        }
        self.rendering = false
        guard self.assetID == id else {
          return
        }
        if let drawn {
          self.picture.layer.contents = drawn
          self.shown = job
          self.place()
        }
        // The controls moved on while this was drawn: only the latest is drawn next.
        if let latest = self.requested, latest != job {
          self.draw(latest)
        }
      }
    }
  }

  // MARK: Layout

  override func layoutSubviews() {
    super.layoutSubviews()
    place()
  }

  private func area() -> CGRect {
    let margin = mode == .crop ? Self.margin : 0
    let rect = bounds.inset(by: insets).insetBy(dx: margin, dy: margin)
    return rect.width > 2 * Self.least && rect.height > 2 * Self.least ? rect : bounds
  }

  private static func fit(_ size: CGSize, in area: CGRect) -> CGRect {
    guard size.width > 0, size.height > 0 else {
      return area
    }
    let scale = min(area.width / size.width, area.height / size.height)
    let fitted = CGSize(width: size.width * scale, height: size.height * scale)
    return CGRect(x: area.midX - fitted.width / 2, y: area.midY - fitted.height / 2, width: fitted.width, height: fitted.height)
  }

  /// Puts the picture, the box and the shade around it where the crop says they go.
  private func place() {
    guard base != nil, let shown else {
      return
    }
    if mode == .thumbnail {
      picture.layer.contentsGravity = .resizeAspectFill
      picture.layer.masksToBounds = true
      picture.transform = .identity
      picture.frame = bounds
      for shade in shades {
        shade.isHidden = true
      }
      return
    }
    // A flip or a turn waits for its picture: the old one would be squeezed into the new shape.
    if shown.whole, shown.edit.flip != edit.flip || shown.edit.turns != edit.turns {
      return
    }
    box = Self.fit(crop.size, in: area())
    picture.layer.contentsGravity = .resize
    picture.transform = .identity
    if shown.whole {
      let bounds = turnedSize
      let scale = box.width / max(crop.size.width, 1)
      let offset = turn(CGPoint(x: crop.center.x - bounds.width / 2, y: crop.center.y - bounds.height / 2), by: -edit.angle)
      picture.bounds = CGRect(origin: .zero, size: bounds)
      picture.center = CGPoint(x: box.midX - scale * offset.x, y: box.midY - scale * offset.y)
      picture.transform = CGAffineTransform(rotationAngle: -edit.angle).scaledBy(x: scale, y: scale)
    } else {
      picture.bounds = CGRect(origin: .zero, size: box.size)
      picture.center = CGPoint(x: box.midX, y: box.midY)
    }
    outline(box)
  }

  /// The box and its shade, which while an edge is dragged are ahead of the crop.
  private func outline(_ rect: CGRect) {
    frameView.isHidden = mode != .crop
    frameView.frame = rect
    frameView.layoutIfNeeded()
    frameView.showsGrid = interacting
    let alpha: CGFloat = mode == .crop ? (interacting ? 0.35 : 0.62) : 1
    shades[0].frame = CGRect(x: 0, y: 0, width: bounds.width, height: max(0, rect.minY))
    shades[1].frame = CGRect(x: 0, y: rect.maxY, width: bounds.width, height: max(0, bounds.height - rect.maxY))
    shades[2].frame = CGRect(x: 0, y: rect.minY, width: max(0, rect.minX), height: rect.height)
    shades[3].frame = CGRect(x: rect.maxX, y: rect.minY, width: max(0, bounds.width - rect.maxX), height: rect.height)
    for shade in shades {
      shade.isHidden = false
      shade.alpha = alpha
    }
  }

  // MARK: Crop gestures

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    mode == .crop && base != nil && shown?.whole == true && crop.size.width > 0
  }

  private func handle(at point: CGPoint) -> Grab {
    var grab: Grab = []
    let tall = point.y > box.minY - Self.reach && point.y < box.maxY + Self.reach
    let wide = point.x > box.minX - Self.reach && point.x < box.maxX + Self.reach
    if tall, abs(point.x - box.minX) < Self.reach {
      grab.insert(.left)
    } else if tall, abs(point.x - box.maxX) < Self.reach {
      grab.insert(.right)
    }
    if wide, abs(point.y - box.minY) < Self.reach {
      grab.insert(.top)
    } else if wide, abs(point.y - box.maxY) < Self.reach {
      grab.insert(.bottom)
    }
    return grab
  }

  private func setInteracting(_ on: Bool) {
    interacting = on
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
      self.outline(self.frameView.frame)
    }
  }

  private func settle() {
    wanted = crop
    interacting = false
    edit.crop = crop.frame(in: turnedSize)
    UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
      self.place()
    }
    report()
  }

  @objc private func panned(_ recognizer: UIPanGestureRecognizer) {
    let move = recognizer.translation(in: self)
    switch recognizer.state {
    case .began:
      let point = recognizer.location(in: self)
      grab = handle(at: CGPoint(x: point.x - move.x, y: point.y - move.y))
      startBox = box
      lastBox = box
      startCrop = crop
      startScale = box.width / max(crop.size.width, 1)
      setInteracting(true)
    case .changed:
      if grab.isEmpty {
        // The photo follows the finger, so the crop goes the other way across it.
        let across = turn(CGPoint(x: -move.x / startScale, y: -move.y / startScale), by: edit.angle)
        crop = startCrop
        crop.center = CGPoint(x: startCrop.center.x + across.x, y: startCrop.center.y + across.y)
        crop.moveInside(turnedSize, angle: edit.angle)
        place()
      } else {
        resize(to: dragged(by: move))
      }
    case .ended, .cancelled, .failed:
      if !grab.isEmpty {
        crop = geometry(for: lastBox)
      }
      settle()
    default:
      break
    }
  }

  @objc private func pinched(_ recognizer: UIPinchGestureRecognizer) {
    switch recognizer.state {
    case .began:
      startCrop = crop
      setInteracting(true)
    case .changed:
      let bounds = turnedSize
      let most = startCrop.room(in: bounds, angle: edit.angle)
      let least = min(most, 0.1 * min(bounds.width, bounds.height) / max(1, min(startCrop.size.width, startCrop.size.height)))
      crop = startCrop
      crop.scale(by: min(max(1 / max(recognizer.scale, 0.01), least), most))
      place()
    case .ended, .cancelled, .failed:
      settle()
    default:
      break
    }
  }

  /// The box an edge or corner dragged this far asks for, before the photo's edges have their say.
  private func dragged(by move: CGPoint) -> CGRect {
    var rect = startBox
    if grab.contains(.left) {
      rect.origin.x = min(startBox.minX + move.x, startBox.maxX - Self.least)
      rect.size.width = startBox.maxX - rect.origin.x
    } else if grab.contains(.right) {
      rect.size.width = max(Self.least, startBox.width + move.x)
    }
    if grab.contains(.top) {
      rect.origin.y = min(startBox.minY + move.y, startBox.maxY - Self.least)
      rect.size.height = startBox.maxY - rect.origin.y
    } else if grab.contains(.bottom) {
      rect.size.height = max(Self.least, startBox.height + move.y)
    }
    guard aspect > 0 else {
      return rect
    }
    let sideways = grab.contains(.left) || grab.contains(.right)
    let upright = grab.contains(.top) || grab.contains(.bottom)
    var size = rect.size
    if (sideways && upright) ? size.width / size.height > aspect : upright {
      size.width = size.height * aspect
    } else {
      size.height = size.width / aspect
    }
    // A corner holds the one across from it still; an edge, the middle of the one across.
    let x = grab.contains(.left) ? startBox.maxX - size.width : grab.contains(.right) ? startBox.minX : startBox.midX - size.width / 2
    let y = grab.contains(.top) ? startBox.maxY - size.height : grab.contains(.bottom) ? startBox.minY : startBox.midY - size.height / 2
    return CGRect(origin: CGPoint(x: x, y: y), size: size)
  }

  /// The crop a box on screen stands for, the photo staying where it was when the drag began.
  private func geometry(for rect: CGRect) -> CropGeometry {
    let across = turn(CGPoint(x: (rect.midX - startBox.midX) / startScale, y: (rect.midY - startBox.midY) / startScale), by: edit.angle)
    return CropGeometry(
      center: CGPoint(x: startCrop.center.x + across.x, y: startCrop.center.y + across.y),
      size: CGSize(width: rect.width / startScale, height: rect.height / startScale)
    )
  }

  private func allowed(_ rect: CGRect) -> Bool {
    area().insetBy(dx: -1, dy: -1).contains(rect) && geometry(for: rect).fits(in: turnedSize, angle: edit.angle)
  }

  /// As far from a box that is allowed towards one that isn't as the photo's edges let it go.
  private func nearest(from good: CGRect, to asked: CGRect) -> CGRect {
    func between(_ part: CGFloat) -> CGRect {
      CGRect(
        x: good.minX + (asked.minX - good.minX) * part,
        y: good.minY + (asked.minY - good.minY) * part,
        width: good.width + (asked.width - good.width) * part,
        height: good.height + (asked.height - good.height) * part
      )
    }
    var low: CGFloat = 0
    var high: CGFloat = 1
    for _ in 0..<14 {
      let middle = (low + high) / 2
      if allowed(between(middle)) {
        low = middle
      } else {
        high = middle
      }
    }
    return between(low)
  }

  private func resize(to asked: CGRect) {
    var next = asked
    if !allowed(asked) {
      if aspect > 0 {
        next = nearest(from: lastBox, to: asked)
      } else {
        // One way at a time, so an edge that has met the photo's doesn't hold the other back.
        var across = lastBox
        across.origin.x = asked.origin.x
        across.size.width = asked.width
        let first = allowed(across) ? across : nearest(from: lastBox, to: across)
        var down = first
        down.origin.y = asked.origin.y
        down.size.height = asked.height
        next = allowed(down) ? down : nearest(from: first, to: down)
      }
    }
    lastBox = next
    outline(next)
  }
}

/// The crop's box: a hairline, a bar at each corner and the middle of each edge to take hold of,
/// and thirds while it is being moved.
private final class CropFrameView: UIView {
  private let bars = (0..<12).map { _ in UIView() }
  private let thirds = (0..<4).map { _ in UIView() }

  var showsGrid = false {
    didSet {
      for line in thirds {
        line.alpha = showsGrid ? 1 : 0
      }
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    layer.borderColor = UIColor.white.withAlphaComponent(0.9).cgColor
    layer.borderWidth = 1
    for line in thirds {
      line.backgroundColor = UIColor.white.withAlphaComponent(0.55)
      line.alpha = 0
      addSubview(line)
    }
    for bar in bars {
      bar.backgroundColor = .white
      addSubview(bar)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    let height = bounds.height
    let thick: CGFloat = 3
    let long = min(22, width / 3, height / 3)
    let hair = 1 / max(traitCollection.displayScale, 1)
    thirds[0].frame = CGRect(x: width / 3, y: 0, width: hair, height: height)
    thirds[1].frame = CGRect(x: width * 2 / 3, y: 0, width: hair, height: height)
    thirds[2].frame = CGRect(x: 0, y: height / 3, width: width, height: hair)
    thirds[3].frame = CGRect(x: 0, y: height * 2 / 3, width: width, height: hair)
    // The corners, each a bar along and a bar down, just outside the hairline.
    bars[0].frame = CGRect(x: -thick, y: -thick, width: long, height: thick)
    bars[1].frame = CGRect(x: -thick, y: -thick, width: thick, height: long)
    bars[2].frame = CGRect(x: width + thick - long, y: -thick, width: long, height: thick)
    bars[3].frame = CGRect(x: width, y: -thick, width: thick, height: long)
    bars[4].frame = CGRect(x: -thick, y: height, width: long, height: thick)
    bars[5].frame = CGRect(x: -thick, y: height + thick - long, width: thick, height: long)
    bars[6].frame = CGRect(x: width + thick - long, y: height, width: long, height: thick)
    bars[7].frame = CGRect(x: width, y: height + thick - long, width: thick, height: long)
    // The middle of each edge.
    bars[8].frame = CGRect(x: (width - long) / 2, y: -thick, width: long, height: thick)
    bars[9].frame = CGRect(x: (width - long) / 2, y: height, width: long, height: thick)
    bars[10].frame = CGRect(x: -thick, y: (height - long) / 2, width: thick, height: long)
    bars[11].frame = CGRect(x: width, y: (height - long) / 2, width: thick, height: long)
  }
}
