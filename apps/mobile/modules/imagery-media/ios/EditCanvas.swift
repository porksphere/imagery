import UIKit

/// The photo in the editor: drawn with the edit as its controls move, and in Crop the box over it,
/// which is dragged by its edges and corners while the photo is moved and pinched underneath, as
/// in Photos. The screen around it is TypeScript; it hands the edit in and is told of the crop.
final class EditCanvas: UIView, UIGestureRecognizerDelegate {
  enum Mode: String {
    case adjust, crop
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
  /// The picture drawn at its full size, once the controls have been still for a moment.
  private var sharpening: DispatchWorkItem?
  private static let stillFor = 0.12

  private let picture = UIView()
  private let shades = [UIView(), UIView(), UIView(), UIView()]
  private let frameView = CropFrameView()
  /// Where the crop is on screen.
  private var box: CGRect = .zero
  private var interacting = false

  private let pan = UIPanGestureRecognizer()
  private let pinch = UIPinchGestureRecognizer()
  /// The edges a finger has hold of; none while it is the photo that is moved.
  private var grab: Grab = []
  private var startBox: CGRect = .zero
  private var startCrop = CropGeometry(center: .zero, size: .zero)
  private var startScale: CGFloat = 1
  private var lastBox: CGRect = .zero
  /// How far past its room the edge in the hand is asked to go, and the clock the photo draws back on while it is.
  private var past: CGFloat = 0
  private var push: CADisplayLink?

  private static let margin: CGFloat = 20
  /// How far from an edge a finger still takes hold of it: further outside the box than in, where
  /// the photo is there to be taken hold of too.
  private static let reach: CGFloat = 30
  private static let reachInside: CGFloat = 20
  private static let least: CGFloat = 64
  /// The crop's shorter side is never less than this much of the photo's.
  private static let deepest: CGFloat = 0.1
  /// How fast the photo draws back from an edge held past its room: a share of its size a second, for each point past.
  private static let pushRate: CGFloat = 0.025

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
    pan.addTarget(self, action: #selector(panned(_:)))
    pan.maximumNumberOfTouches = 2
    pan.delegate = self
    addGestureRecognizer(pan)
    pinch.addTarget(self, action: #selector(pinched(_:)))
    pinch.delegate = self
    addGestureRecognizer(pinch)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  private var turnedSize: CGSize {
    edit.turned(base?.size ?? .zero)
  }

  // MARK: The edit

  func apply() {
    if assetID != openedID {
      load()
    }
    guard let photo = base?.size else {
      return
    }
    if interacting, mode != .crop {
      // The mode moved on with a finger still on the photo: the crop is what it had made of it.
      for recognizer: UIGestureRecognizer in [pan, pinch] {
        recognizer.isEnabled = false
        recognizer.isEnabled = true
      }
      letGo()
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
    if !moved, interacting, next.straighten != edit.straighten {
      // The ruler still coasting while the photo is moved: the crop asked for is the one the fingers have made.
      wanted = crop
    }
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
    sharpening?.cancel()
    sharpening = nil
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
    guard base != nil else {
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
    sharpening?.cancel()
    sharpening = nil
    if !rendering {
      draw(job, sharp: false)
    }
  }

  /// Draws the photo with a job's edit: on the smaller copy first, which keeps up with a control
  /// as it moves, and on the larger one once nothing has moved for a moment. One at a time.
  private func draw(_ job: Job, sharp: Bool) {
    guard let base else {
      return
    }
    rendering = true
    EditRenderer.queue.async { [weak self] in
      let drawn = EditRenderer.drawn(sharp ? base.preview : base.quick, edit: job.edit, levels: base.levels, longSide: base.longSide)
      DispatchQueue.main.async {
        guard let self else {
          return
        }
        self.rendering = false
        guard self.base === base, let latest = self.requested else {
          // Another photo was opened while this was drawn.
          if let latest = self.requested {
            self.draw(latest, sharp: false)
          }
          return
        }
        // A smaller picture is shown even when the controls have moved on, so the photo keeps
        // moving with them; a larger one of an edit they have left is not.
        if let drawn, latest == job || !sharp {
          self.picture.layer.contents = drawn
          self.shown = job
          self.place()
        }
        if latest != job {
          self.draw(latest, sharp: false)
        } else if !sharp {
          let work = DispatchWorkItem { [weak self] in
            guard let self, self.requested == job, !self.rendering else {
              return
            }
            self.draw(job, sharp: true)
          }
          self.sharpening = work
          DispatchQueue.main.asyncAfter(deadline: .now() + Self.stillFor, execute: work)
        }
      }
    }
  }

  // MARK: Layout

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil, interacting {
      letGo()
    }
  }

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
    // A flip or a turn waits for its picture: the old one would be squeezed into the new shape.
    if shown.whole, shown.edit.flip != edit.flip || shown.edit.turns != edit.turns {
      return
    }
    picture.layer.contentsGravity = .resize
    if shown.whole, !grab.isEmpty {
      // An edge in the hand: the box is ahead of the crop, and the photo is where the drag has it.
      lay(startCrop.center, at: CGPoint(x: startBox.midX, y: startBox.midY), scale: startScale)
      outline(lastBox)
      return
    }
    box = Self.fit(crop.size, in: area())
    if shown.whole {
      lay(crop.center, at: CGPoint(x: box.midX, y: box.midY), scale: box.width / max(crop.size.width, 1))
    } else {
      picture.bounds = CGRect(origin: .zero, size: box.size)
      picture.center = CGPoint(x: box.midX, y: box.midY)
      picture.transform = .identity
    }
    outline(box)
  }

  /// The whole turned photo, the point `center` of it at `point` on screen. Bounds, centre and
  /// transform are each set once: under an animation, a transform put back to none on the way to
  /// the next one is animated through.
  private func lay(_ center: CGPoint, at point: CGPoint, scale: CGFloat) {
    let bounds = turnedSize
    let offset = turn(CGPoint(x: center.x - bounds.width / 2, y: center.y - bounds.height / 2), by: -edit.angle)
    picture.bounds = CGRect(origin: .zero, size: bounds)
    picture.center = CGPoint(x: point.x - scale * offset.x, y: point.y - scale * offset.y)
    picture.transform = CGAffineTransform(rotationAngle: -edit.angle).scaledBy(x: scale, y: scale)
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
    // UIKit asks the view under a touch about every recognizer that touch is part of, not only its own.
    guard gestureRecognizer === pan || gestureRecognizer === pinch else {
      return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    guard mode == .crop, base != nil, shown?.whole == true, crop.size.width > 0 else {
      return false
    }
    // An edge in the hand is not also a pinch.
    return gestureRecognizer === pan || grab.isEmpty
  }

  /// Two fingers move the photo and size it at once, as a scroll view's do: one recognizer shutting
  /// the other out, whichever began first decided what a pinch did.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    (gestureRecognizer === pan && other === pinch) || (gestureRecognizer === pinch && other === pan)
  }

  /// A drag on the photo is the photo's before it is a swipe back from anywhere on the screen.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    gestureRecognizer === pan && other !== pinch && other is UIPanGestureRecognizer
  }

  private func handle(at point: CGPoint) -> Grab {
    func near(_ inward: CGFloat) -> Bool {
      inward > -Self.reach && inward < Self.reachInside
    }
    var grab: Grab = []
    let tall = point.y > box.minY - Self.reach && point.y < box.maxY + Self.reach
    let wide = point.x > box.minX - Self.reach && point.x < box.maxX + Self.reach
    if tall, near(point.x - box.minX) {
      grab.insert(.left)
    } else if tall, near(box.maxX - point.x) {
      grab.insert(.right)
    }
    if wide, near(point.y - box.minY) {
      grab.insert(.top)
    } else if wide, near(box.maxY - point.y) {
      grab.insert(.bottom)
    }
    return grab
  }

  private func moving(_ recognizer: UIGestureRecognizer) -> Bool {
    recognizer.state == .began || recognizer.state == .changed
  }

  private func setInteracting(_ on: Bool) {
    guard on != interacting else {
      return
    }
    interacting = on
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
      self.outline(self.frameView.frame)
    }
  }

  /// An edge let go of: the crop is the box as it was left.
  private func letGo() {
    push?.invalidate()
    push = nil
    past = 0
    if !grab.isEmpty {
      crop = geometry(for: lastBox)
      grab = []
    }
    settle()
  }

  /// The fingers are off: the crop is what they left, and the box goes back to fill its room.
  private func settle() {
    guard interacting else {
      return
    }
    wanted = crop
    interacting = false
    edit.crop = crop.frame(in: turnedSize)
    UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
      self.place()
    }
    report()
  }

  /// The photo goes with the fingers, so the crop goes the other way across it. Step by step from
  /// where it is, as a scroll view goes: a drag past the photo's edge turns back at once.
  private func slide(by move: CGPoint) {
    let scale = box.width / max(crop.size.width, 1)
    let across = turn(CGPoint(x: -move.x / scale, y: -move.y / scale), by: edit.angle)
    crop.center = CGPoint(x: crop.center.x + across.x, y: crop.center.y + across.y)
    crop.moveInside(turnedSize, angle: edit.angle)
    place()
  }

  /// The photo larger or smaller by `factor`, the part of it under `point` staying there. Smaller,
  /// it is moved over as its edges meet the box's, down to the whole of it.
  private func zoom(by factor: CGFloat, about point: CGPoint) {
    let bounds = turnedSize
    let scale = box.width / max(crop.size.width, 1)
    let reach = turn(CGPoint(x: (point.x - box.midX) / scale, y: (point.y - box.midY) / scale), by: edit.angle)
    let held = CGPoint(x: crop.center.x + reach.x, y: crop.center.y + reach.y)
    let most = crop.growth(in: bounds, angle: edit.angle)
    let least = min(1, Self.deepest * min(bounds.width, bounds.height) / max(1, min(crop.size.width, crop.size.height)))
    let change = min(max(1 / max(factor, 0.01), least), max(most, least))
    crop.scale(by: change)
    crop.center = CGPoint(x: held.x - reach.x * change, y: held.y - reach.y * change)
    crop.moveInside(bounds, angle: edit.angle)
    place()
  }

  @objc private func panned(_ recognizer: UIPanGestureRecognizer) {
    switch recognizer.state {
    case .began:
      let move = recognizer.translation(in: self)
      let point = recognizer.location(in: self)
      // One finger by an edge or a corner drags it; anywhere else, or two fingers anywhere, the photo.
      grab = recognizer.numberOfTouches > 1 || moving(pinch) ? [] : handle(at: CGPoint(x: point.x - move.x, y: point.y - move.y))
      // What the finger moved before this was known for a drag is let go, not jumped over.
      recognizer.setTranslation(.zero, in: self)
      if !grab.isEmpty {
        startBox = box
        lastBox = box
        startCrop = crop
        startScale = box.width / max(crop.size.width, 1)
        past = 0
        push?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(pushed(_:)))
        link.add(to: .main, forMode: .common)
        push = link
      }
      setInteracting(true)
    case .changed:
      if !grab.isEmpty, recognizer.numberOfTouches > 1 {
        // A second finger: from here the two move the photo, under the box as the first left it.
        push?.invalidate()
        push = nil
        crop = geometry(for: lastBox)
        grab = []
        recognizer.setTranslation(.zero, in: self)
        UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
          self.place()
        }
      }
      if grab.isEmpty {
        slide(by: recognizer.translation(in: self))
        recognizer.setTranslation(.zero, in: self)
      } else {
        resize(to: dragged(by: recognizer.translation(in: self)))
      }
    case .ended, .cancelled, .failed:
      if !grab.isEmpty {
        letGo()
      } else if !moving(pinch) {
        settle()
      }
    default:
      break
    }
  }

  @objc private func pinched(_ recognizer: UIPinchGestureRecognizer) {
    switch recognizer.state {
    case .began:
      recognizer.scale = 1
      setInteracting(true)
    case .changed:
      zoom(by: recognizer.scale, about: recognizer.location(in: self))
      recognizer.scale = 1
    case .ended, .cancelled, .failed:
      if !moving(pan) {
        settle()
      }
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

  /// How far a box reaches past the room there is for it, on the sides the hand is moving (any
  /// side, where the shape is held: one edge carries the others).
  private func overshoot(of rect: CGRect) -> CGFloat {
    let room = area()
    let held = aspect > 0
    var most: CGFloat = 0
    if held || grab.contains(.left) {
      most = max(most, room.minX - rect.minX)
    }
    if held || grab.contains(.right) {
      most = max(most, rect.maxX - room.maxX)
    }
    if held || grab.contains(.top) {
      most = max(most, room.minY - rect.minY)
    }
    if held || grab.contains(.bottom) {
      most = max(most, rect.maxY - room.maxY)
    }
    return most
  }

  /// An edge held past the room it has: the photo draws back from under the box, as Photos' does,
  /// so the box takes in more of it; faster the further past. The box can't follow the finger out
  /// there, and without this a crop could be widened only by a pinch.
  @objc private func pushed(_ link: CADisplayLink) {
    guard !grab.isEmpty, past > 0, shown?.whole == true else {
      return
    }
    let elapsed = CGFloat(link.targetTimestamp - link.timestamp)
    let factor = max(0.9, 1 - min(past, 2 * Self.reach) * Self.pushRate * elapsed)
    let sideways = grab.contains(.left) || grab.contains(.right)
    let upright = grab.contains(.top) || grab.contains(.bottom)
    // About the point the hand's edge is across from, which stays where it is on screen.
    let hold = CGPoint(
      x: grab.contains(.left) ? lastBox.maxX : grab.contains(.right) ? lastBox.minX : lastBox.midX,
      y: grab.contains(.top) ? lastBox.maxY : grab.contains(.bottom) ? lastBox.minY : lastBox.midY
    )
    let center = startCrop.center
    let scale = startScale
    let boxes = (start: startBox, last: lastBox)
    let reach = turn(CGPoint(x: (hold.x - startBox.midX) / scale, y: (hold.y - startBox.midY) / scale), by: edit.angle)
    // Along the way the edge is dragged the box stays and takes in more. Across it, where the
    // shape is free, the box holds what it held, so it draws in with the photo.
    func drawnIn(_ rect: CGRect, by part: CGFloat) -> CGRect {
      guard aspect == 0 else {
        return rect
      }
      var rect = rect
      if !sideways {
        rect.origin.x = hold.x + (rect.minX - hold.x) * part
        rect.size.width *= part
      }
      if !upright {
        rect.origin.y = hold.y + (rect.minY - hold.y) * part
        rect.size.height *= part
      }
      return rect
    }
    func drawn(back part: CGFloat) -> Bool {
      startCrop.center = CGPoint(x: center.x + reach.x * (1 - 1 / part), y: center.y + reach.y * (1 - 1 / part))
      startScale = scale * part
      startBox = drawnIn(boxes.start, by: part)
      lastBox = drawnIn(boxes.last, by: part)
      return lastBox.width >= Self.least && lastBox.height >= Self.least && geometry(for: lastBox).fits(in: turnedSize, angle: edit.angle)
    }
    if !drawn(back: factor) {
      // As far as the photo's own edges allow.
      var low = factor
      var high: CGFloat = 1
      for _ in 0..<10 {
        let middle = (low + high) / 2
        if drawn(back: middle) {
          high = middle
        } else {
          low = middle
        }
      }
      _ = drawn(back: high)
    }
    place()
  }

  private func resize(to asked: CGRect) {
    past = overshoot(of: asked)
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
