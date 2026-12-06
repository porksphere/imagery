import ExpoModulesCore
import Photos
import UIKit

private final class GridCollectionView: UICollectionView {
  var insetsChanged: (() -> Void)?
  /// Until when a scroll to the top is the reader's own, from a tap on the status bar.
  var scrollToTopAllowedUntil: CFTimeInterval = 0
  /// Until when nothing may take the grid to its top, not even the status bar: through a pinch and
  /// a moment after it settles. On the folded Duo the status bar is in the control bar beside the
  /// grid, where a pinch's finger can come down and lift as a tap on it.
  var quietUntil: CFTimeInterval = 0
  private var lastNote: CFTimeInterval = 0
  /// What the report's times count from: the last pinch's start.
  var clock: CFTimeInterval = 0
  /// Moves the grid didn't make itself, with what asked for them, for the diagnostics report.
  private(set) var foreignMoves: [[String: Any]] = []
  private var moving = false

  override func adjustedContentInsetDidChange() {
    super.adjustedContentInsetDidChange()
    insetsChanged?()
  }

  /// The grid's own moves go through here, so that any other is noted; a long one of its own is
  /// noted too, with what asked for it.
  func place(_ y: CGFloat) {
    if abs(y - super.contentOffset.y) > bounds.height {
      note(to: y, animated: false, blocked: false, own: true)
    }
    moving = true
    contentOffset = CGPoint(x: -adjustedContentInset.left, y: y)
    moving = false
  }

  /// UIKit asking whether a tap on the status bar may take the grid to its top.
  func mayScrollToTop() -> Bool {
    let now = CACurrentMediaTime()
    let allowed = now > quietUntil
    note(to: -adjustedContentInset.top, animated: true, blocked: !allowed, own: false, statusBar: true)
    if allowed {
      scrollToTopAllowedUntil = now + 1
    }
    return allowed
  }

  func forgetMoves() {
    foreignMoves = []
  }

  override var contentOffset: CGPoint {
    get { super.contentOffset }
    set {
      let current = super.contentOffset
      if !moving, !isTracking, !isDragging, !isDecelerating {
        // Through a pinch and a moment after, nothing but the grid itself takes it up toward its
        // top, by whatever way UIKit tries it: each frame of such a scroll is refused.
        if CACurrentMediaTime() < quietUntil, newValue.y < current.y - 0.5 {
          if CACurrentMediaTime() - lastNote > 0.4 {
            note(to: newValue.y, animated: false, blocked: true)
          }
          return
        }
        // A move nobody's finger made: its first frame is noted (an animation's frames follow it).
        if abs(newValue.y - current.y) > 20, CACurrentMediaTime() - lastNote > 0.4 {
          note(to: newValue.y, animated: false, blocked: false)
        }
      }
      super.contentOffset = newValue
    }
  }

  // Something kept scrolling the grid to its top, the oldest photos, once a pinch settled. Nothing
  // in the grid asks for that, and the reader asks for it only by tapping the status bar, so a long
  // animated scroll to the top from anywhere else is refused, and noted with what asked.
  override func setContentOffset(_ offset: CGPoint, animated: Bool) {
    if animated, !moving {
      let now = CACurrentMediaTime()
      let toTop = offset.y <= -adjustedContentInset.top + 1
      let far = super.contentOffset.y - offset.y > bounds.height
      let blocked = toTop && ((far && now > scrollToTopAllowedUntil) || now < quietUntil)
      note(to: offset.y, animated: true, blocked: blocked)
      if blocked {
        return
      }
    }
    super.setContentOffset(offset, animated: animated)
  }

  private func note(to y: CGFloat, animated: Bool, blocked: Bool, own: Bool = false, statusBar: Bool = false) {
    lastNote = CACurrentMediaTime()
    guard foreignMoves.count < 12 else {
      return
    }
    let stack = Thread.callStackSymbols.dropFirst(2).prefix(14).map { line in
      line.split(separator: " ", omittingEmptySubsequences: true).dropFirst(3).joined(separator: " ")
    }
    foreignMoves.append([
      "ms": ((CACurrentMediaTime() - clock) * 1000).rounded(),
      "from": Double(super.contentOffset.y),
      "to": Double(y),
      "animated": animated,
      "blocked": blocked,
      "own": own,
      "statusBar": statusBar,
      "quiet": CACurrentMediaTime() < quietUntil,
      "stack": stack,
    ])
  }
}

/// A density the pinch draws beside the grid: its tiles where the grid would put them at that
/// density and scroll offset, so that when the pinch settles on it the grid takes its place unseen.
/// Rows are added as they come into view, so a pinch starts with only what the screen shows.
private final class GhostLevel: UIView {
  private let geometry: GridGeometry
  private let offset: CGFloat
  private let thumbnails: GridThumbnails
  private let make: (Int) -> TileContent
  private let count: Int
  private var made: ClosedRange<Int>?
  /** The rows drawn so far, for the pinch trace. */
  var rows: ClosedRange<Int>? { made }

  init(
    frame: CGRect,
    geometry: GridGeometry,
    offset: CGFloat,
    count: Int,
    thumbnails: GridThumbnails,
    make: @escaping (Int) -> TileContent
  ) {
    self.geometry = geometry
    self.offset = offset
    self.count = count
    self.thumbnails = thumbnails
    self.make = make
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  /// Draws the rows that hold content from `top` to `bottom`, in the grid's content coordinates.
  func cover(from top: CGFloat, to bottom: CGFloat) {
    guard geometry.pitch > 0, geometry.rows > 0, top.isFinite, bottom.isFinite else {
      return
    }
    let first = max(0, Int(floor(top / geometry.pitch)))
    let last = min(geometry.rows - 1, Int(floor(bottom / geometry.pitch)))
    guard first <= last else {
      return
    }
    guard let made else {
      add(first...last)
      self.made = first...last
      return
    }
    if first < made.lowerBound {
      add(first...(made.lowerBound - 1))
    }
    if last > made.upperBound {
      add((made.upperBound + 1)...last)
    }
    self.made = min(first, made.lowerBound)...max(last, made.upperBound)
  }

  private func add(_ rows: ClosedRange<Int>) {
    let first = rows.lowerBound * geometry.columns
    let last = min(count - 1, (rows.upperBound + 1) * geometry.columns - 1)
    guard first <= last else {
      return
    }
    for index in first...last {
      var frame = geometry.frame(at: index)
      frame.origin.y -= offset
      let tile = TileView(frame: frame)
      tile.show(make(index), thumbnails: thumbnails)
      addSubview(tile)
    }
  }

  func dispose() {
    for case let tile as TileView in subviews {
      tile.reset()
    }
    removeFromSuperview()
  }
}

private struct Zoom {
  let plan: ZoomMath.Plan
  let geometries: [GridGeometry]
  /// Each density's cell pitch, tile and gap.
  let pitches: [CGFloat]
  /// The apparent cell pitch the pinch asks for.
  var size: CGFloat
  /// Where the point the pinch began on is drawn: there, until it settles onto the chosen
  /// density's own spot for that photo.
  var point: CGPoint
}

private final class PreviewController: UIViewController {
  private let imageView = UIImageView()

  init(image: UIImage?, size: CGSize) {
    super.init(nibName: nil, bundle: nil)
    preferredContentSize = size
    imageView.image = image
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func loadView() {
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    imageView.backgroundColor = .secondarySystemBackground
    view = imageView
  }

  func show(_ image: UIImage) {
    imageView.image = image
  }
}

/// Photos' grid: square tiles, oldest first and opening at the newest, pinched between densities.
/// TypeScript sends the assets and the densities and is told what was tapped, toggled, chosen
/// from a tile's menu, and which density a pinch settled on.
final class PhotoGridView: ExpoView, UICollectionViewDataSource, UICollectionViewDelegate,
  UICollectionViewDataSourcePrefetching, UIGestureRecognizerDelegate {
  let onOpen = EventDispatcher()
  let onToggle = EventDispatcher()
  let onMenu = EventDispatcher()
  let onLevel = EventDispatcher()
  /// The dates of the photos in view, oldest and newest, and whether the newest photo is among them.
  let onVisibleDates = EventDispatcher()

  var ids: [String] = [] {
    didSet { dataChanged = true }
  }
  /// Whether each photo is safely on the server: an album's from TypeScript, the timeline's read
  /// with its rows.
  var backed: [Bool] = []
  var favorites: [Bool] = [] {
    didSet { dataChanged = true }
  }
  var durations: [String] = [] {
    didSet { dataChanged = true }
  }
  /// What each tile says along its foot, in the trash: the days it has left.
  private var notes: [String] = []
  /// When each photo was taken (ms), for the dates over the grid; read with the rows from the database.
  var dates: [Double] = [] {
    didSet { datesChanged = true }
  }
  private var datesChanged = false
  private var lastVisible: (first: Int, last: Int, newest: Bool)?
  var columns: [Int] = [] {
    didSet { levelsChanged = true }
  }
  var gaps: [Double] = [] {
    didSet { levelsChanged = true }
  }
  var radii: [Double] = [] {
    didSet { levelsChanged = true }
  }
  var requestedLevel = 0 {
    didSet { levelsChanged = true }
  }
  var aspectFit = false {
    didSet { tilesChanged = true }
  }
  var selecting = false {
    didSet { tilesChanged = true }
  }
  var selectedIDs: Set<String> = [] {
    didSet { tilesChanged = true }
  }
  var hiddenID: String? {
    didSet { tilesChanged = true }
  }
  var albumIDs: [String] = []
  var albumTitles: [String] = []
  var serverURL: String? {
    didSet { serverChanged = true }
  }
  var serverToken: String? {
    didSet { serverChanged = true }
  }
  /** The server's trash, whose photos can only be recovered. */
  var trash = false
  /// The grid shows the archive: a photo's long press offers Unarchive in place of Archive.
  var archived = false
  /// Someone else's photos, seen through a shared album: they can only be saved to the account's
  /// own library, and taken out of the album where `removesTheirs` says the account may.
  var theirIDs: Set<String> = []
  var removesTheirs = false
  /// Where the grid reads its photos itself: the app's database, and TypeScript's query against
  /// the timeline view. With a query, `ids` and their badges aren't sent; `generation` says when to
  /// read again.
  var databasePath: String? {
    didSet { databaseChanged = true }
  }
  var query: String? {
    didSet { databaseChanged = true }
  }
  var generation = 0 {
    didSet { databaseChanged = true }
  }
  private var thumbhashes: [String?] = []
  /// Where each photo waiting on backup is, by local identifier, from the runner's queue.
  private var backupBadges: [String: String] = [:]
  private var badgesPending = false
  private var backupObserver: NSObjectProtocol?
  private var editObserver: NSObjectProtocol?
  private var databaseChanged = false
  private let reader = DispatchQueue(label: "com.porksphere.imagery.grid.reader", qos: .userInitiated)
  private var readToken = 0
  /// A new list (another scope or filter) opens at its newest, as a grid does when first shown.
  var listKey = "" {
    didSet {
      if listKey != oldValue {
        pinnedToEnd = true
      }
    }
  }

  private static let flick: CGFloat = 0.6
  private static let settleStiffness: CGFloat = 24
  private static let settleLongest: CGFloat = 0.6
  private static let quietAfterPinch: CFTimeInterval = 1.5

  private let layout = GridLayout()
  private let thumbnails = GridThumbnails()
  private lazy var collectionView: GridCollectionView = {
    let view = GridCollectionView(frame: .zero, collectionViewLayout: self.layout)
    view.dataSource = self
    view.delegate = self
    view.prefetchDataSource = self
    view.register(GridCell.self, forCellWithReuseIdentifier: GridCell.reuse)
    view.register(MonthLabelView.self, forSupplementaryViewOfKind: GridLayout.monthKind, withReuseIdentifier: MonthLabelView.reuse)
    view.backgroundColor = .systemBackground
    view.alwaysBounceVertical = true
    view.contentInsetAdjustmentBehavior = .automatic
    view.automaticallyAdjustsScrollIndicatorInsets = false
    view.insetsChanged = { [weak self] in
      self?.insetsDidChange()
    }
    return view
  }()
  private lazy var pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
  /// Over the list while a pinch draws every density itself. The list is never transformed: a
  /// transformed view loses its safe area, and UIKit then moves the list to fit insets of zero,
  /// sliding the grid mid-pinch and throwing it to the top once the pinch let go.
  private let backdrop = UIView()
  /// Where the pinch draws its layers: the list's content area, beside any column at its sides,
  /// clipped so no layer runs under it.
  private let stage = UIView()

  private var dataChanged = false
  private var levelsChanged = false
  private var tilesChanged = false
  private var serverChanged = false
  private var localIDs: [String] = []
  private var indexOf: [String: Int] = [:]
  private var levels: [GridLevel] = []
  private var levelIndex = 0
  /// Held at the newest until the reader scrolls away, and again once they scroll back down to it.
  private var pinnedToEnd = true
  private var zoom: Zoom?
  private var ghosts: [Int: GhostLevel] = [:]
  private var settleLink: CADisplayLink?
  private var settleStart: CFTimeInterval = 0
  private var settleFrom: CGFloat = 0
  private var settleTarget = 0
  /// What the last pinch planned and where it ended, for the diagnostics report.
  private var lastPinch: [String: Any] = [:]
  /// The last pinch frame by frame (`traceColumns` names each value), so a recording of it can be
  /// matched against what was drawn. Kept to the first few seconds.
  private var trace: [[Double]] = []
  private var traceStart: CFTimeInterval = 0
  private var finger: (scale: CGFloat, point: CGPoint, touches: Int) = (1, .zero, 0)
  private static let traceLimit = 900
  static let traceColumns = [
    "ms", "settling", "fingerScale", "fingerX", "fingerY", "touches", "size", "pointX", "pointY", "position",
    "fade", "shift",
    "frontLevel", "frontAlpha", "frontScale", "frontTx", "frontTy", "frontFirstRow", "frontLastRow",
    "backLevel", "backAlpha", "backScale", "backTx", "backTy", "backFirstRow", "backLastRow",
  ]

  deinit {
    if let backupObserver {
      NotificationCenter.default.removeObserver(backupObserver)
    }
    if let editObserver {
      NotificationCenter.default.removeObserver(editObserver)
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backupObserver = NotificationCenter.default.addObserver(forName: BackupEngine.changed, object: nil, queue: .main) { [weak self] _ in
      self?.refreshBadgesSoon()
    }
    editObserver = NotificationCenter.default.addObserver(forName: EditSource.changed, object: nil, queue: .main) { [weak self] note in
      if let id = note.userInfo?["id"] as? String {
        self?.photoEdited(id)
      }
    }
    refreshBadgesSoon()
    clipsToBounds = true
    backgroundColor = .systemBackground
    addSubview(collectionView)
    backdrop.backgroundColor = .systemBackground
    backdrop.isUserInteractionEnabled = false
    backdrop.isHidden = true
    addSubview(backdrop)
    stage.clipsToBounds = true
    stage.isUserInteractionEnabled = false
    addSubview(stage)
    pinch.delegate = self
    addGestureRecognizer(pinch)
  }

  // MARK: - Props

  func apply() {
    if databaseChanged {
      databaseChanged = false
      readDatabase()
    }
    if serverChanged {
      serverChanged = false
      if let serverURL, let serverToken {
        thumbnails.server = (url: serverURL, token: serverToken)
      } else {
        thumbnails.server = nil
      }
      tilesChanged = true
    }
    if levelsChanged {
      levelsChanged = false
      levels = columns.indices.map { i in
        GridLevel(
          columns: columns[i],
          gap: CGFloat(i < gaps.count ? gaps[i] : 0),
          radius: CGFloat(i < radii.count ? radii[i] : 0)
        )
      }
    }
    if datesChanged {
      // An album's dates come with its photos from TypeScript; it is small enough to mark here.
      datesChanged = false
      layout.marks = GridMonths.marks(dates)
    }
    if dataChanged {
      let started = CFAbsoluteTimeGetCurrent()
      defer {
        Watchdog.shared.note("grid shows \(ids.count) \(Int((CFAbsoluteTimeGetCurrent() - started) * 1000))ms")
      }
      dataChanged = false
      lastVisible = nil
      cancelZoom()
      // The tile at the top of what shows stays where it is, wherever the change put it in the list.
      let anchor = pinnedToEnd ? nil : topItem()
      localIDs = ids.map { $0.hasPrefix("ph://") ? String($0.dropFirst(5)) : $0 }
      indexOf = Dictionary(ids.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { first, _ in first })
      thumbnails.index(localIDs)
      collectionView.reloadData()
      if let anchor, let index = indexOf[anchor.id] {
        collectionView.layoutIfNeeded()
        setOffset(geometry.frame(at: index).minY - anchor.y)
      }
    }
    if !levels.isEmpty {
      let wanted = min(max(0, requestedLevel), levels.count - 1)
      if wanted != levelIndex || layout.level != levels[wanted] {
        cancelZoom()
        let anchor = pinnedToEnd ? nil : centerItem()
        levelIndex = wanted
        layout.level = levels[wanted]
        collectionView.layoutIfNeeded()
        if let anchor {
          keep(anchor)
        }
        tilesChanged = true
      }
    }
    if tilesChanged {
      tilesChanged = false
      refreshVisibleTiles()
    }
    applyLift()
    updateMarks()
    setNeedsLayout()
    warmSoon()
    reportVisible()
  }

  /// The densest grid, where months are marked and a short library rests at the top; none for a
  /// grid of one density.
  private var densestLevel: Int {
    levels.count > 1 ? levels.count - 1 : -1
  }

  /// Months are marked over the densest grid alone, where the photos are too small to tell apart.
  private func updateMarks() {
    layout.showsMarks = levelIndex == densestLevel
  }

  /// Tells TypeScript the dates in view when they change by a day, or the newest photo comes into or
  /// out of view, for the title's subtitle.
  private func reportVisible() {
    guard zoom == nil, !ids.isEmpty, dates.count == ids.count else {
      return
    }
    let g = geometry
    guard g.pitch > 0, collectionView.bounds.height > 0 else {
      return
    }
    let inset = collectionView.adjustedContentInset
    let top = collectionView.contentOffset.y + inset.top
    let bottom = max(top + 1, collectionView.contentOffset.y + collectionView.bounds.height - inset.bottom)
    let firstRow = max(0, Int(floor(top / g.pitch)))
    let lastRow = max(firstRow, Int(floor((bottom - 1) / g.pitch)))
    let first = min(ids.count - 1, firstRow * g.columns)
    let last = min(ids.count - 1, lastRow * g.columns + g.columns - 1)
    guard first <= last else {
      return
    }
    let visible = (first: GridMonths.day(dates[first]), last: GridMonths.day(dates[last]), newest: last == ids.count - 1)
    if let lastVisible, lastVisible == visible {
      return
    }
    lastVisible = visible
    onVisibleDates(["first": dates[first], "last": dates[last], "newest": visible.newest])
  }

  // MARK: - Reading the database

  /// Runs the query off the main thread; only the newest read is shown.
  private func readDatabase() {
    guard let path = databasePath, let query else {
      return
    }
    readToken += 1
    let token = readToken
    // The trash is in the order its photos were deleted, so the months they were taken in don't run together.
    let dated = !trash
    reader.async { [weak self] in
      let started = CFAbsoluteTimeGetCurrent()
      let rows = TimelineReader.read(path: path, query: query)
      let marks = dated ? rows.map { GridMonths.marks($0.dates) } ?? [] : []
      Watchdog.shared.note("grid read \(rows?.ids.count ?? -1) rows \(Int((CFAbsoluteTimeGetCurrent() - started) * 1000))ms")
      DispatchQueue.main.async {
        guard let self, self.readToken == token, let rows else {
          return
        }
        self.dates = rows.dates
        self.datesChanged = false
        self.layout.marks = marks
        self.ids = rows.ids
        self.favorites = rows.favorites
        self.durations = zip(rows.videos, rows.durations).map { video, ms in video ? Self.duration(ms ?? 0) : "" }
        let now = Date().timeIntervalSince1970 * 1000
        self.notes = rows.deleted.map { at in at.map { Self.daysLeft(deleted: $0, now: now) } ?? "" }
        self.thumbhashes = rows.thumbhashes
        self.backed = rows.backed
        self.apply()
      }
    }
  }

  private static let trashDays = 30.0

  /// How long a photo deleted then has before the server deletes it for good.
  private static func daysLeft(deleted: Double, now: Double) -> String {
    let day = 24 * 60 * 60_000.0
    let left = max(0, Int(((deleted - now) / day + trashDays).rounded(.up)))
    return left == 1 ? "1 day" : "\(left) days"
  }

  private static func duration(_ milliseconds: Int) -> String {
    let total = Int((Double(milliseconds) / 1000).rounded())
    return "\(total / 60):\(String(format: "%02d", total % 60))"
  }

  /// The first tile at least partly in view under the bar, and how far down the list's frame it is.
  private func topItem() -> (id: String, y: CGFloat)? {
    let g = geometry
    guard !ids.isEmpty, g.pitch > 0, collectionView.bounds.height > 0 else {
      return nil
    }
    let top = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    let row = min(g.rows - 1, max(0, Int(top / g.pitch)))
    let index = min(ids.count - 1, row * g.columns)
    return (ids[index], g.frame(at: index).minY - collectionView.contentOffset.y)
  }

  // MARK: - Layout and scrolling

  override func layoutSubviews() {
    super.layoutSubviews()
    backdrop.frame = bounds
    // Mid-pinch the layers are drawn for this size; a new size waits until the pinch settles.
    guard zoom == nil else {
      return
    }
    defer {
      stage.frame = contentArea
    }
    if collectionView.bounds.size != bounds.size {
      let anchor = pinnedToEnd ? nil : centerItem()
      collectionView.transform = .identity
      collectionView.bounds = CGRect(origin: collectionView.bounds.origin, size: bounds.size)
      collectionView.center = CGPoint(x: bounds.midX, y: bounds.midY)
      collectionView.layoutIfNeeded()
      if let anchor {
        keep(anchor)
      }
    }
    applySides()
    applyLift()
    applyIndicator()
    if pinnedToEnd {
      pinToEnd()
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    setNeedsLayout()
  }

  private func insetsDidChange() {
    applySides()
    applyLift()
    applyIndicator()
    if pinnedToEnd {
      pinToEnd()
    }
  }

  /// The list spans the view, under any column at its sides (a phone on its side, the Duo's
  /// control bar), so its scroll indicator stands at the screen's edge as Photos' does; its
  /// photos keep beside the column, by the list's own insets at the sides. UIKit insets a list
  /// that only scrolls up and down at its top and bottom alone.
  private func applySides() {
    guard zoom == nil else {
      return
    }
    let adjusted = collectionView.adjustedContentInset
    let own = collectionView.contentInset
    let safe = collectionView.safeAreaInsets
    let left = max(0, safe.left - (adjusted.left - own.left))
    let right = max(0, safe.right - (adjusted.right - own.right))
    guard abs(own.left - left) > 0.5 || abs(own.right - right) > 0.5 else {
      return
    }
    let anchor = pinnedToEnd ? nil : centerItem()
    collectionView.contentInset = UIEdgeInsets(top: own.top, left: left, bottom: own.bottom, right: right)
    layout.invalidateLayout()
    collectionView.layoutIfNeeded()
    if let anchor {
      keep(anchor)
    } else {
      collectionView.place(collectionView.contentOffset.y)
    }
    stage.frame = contentArea
  }

  /// Under the bars, and at the screen's edge where a column stands at the side of a window taller
  /// than wide (the folded Duo's control bar), as Photos puts it; inside the safe area elsewhere.
  private func applyIndicator() {
    let system = systemInsets
    let safe = collectionView.safeAreaInsets
    let column = bounds.height > bounds.width
    let wanted = UIEdgeInsets(top: system.top, left: 0, bottom: system.bottom, right: column ? 0 : safe.right)
    if collectionView.verticalScrollIndicatorInsets != wanted {
      collectionView.verticalScrollIndicatorInsets = wanted
    }
  }

  /// The width the photos are laid out across: the list's, less its insets at the sides.
  private var contentWidth: CGFloat {
    let inset = collectionView.adjustedContentInset
    return max(1, collectionView.bounds.width - inset.left - inset.right)
  }

  /// The content area in this view's coordinates, where the photos are drawn.
  private var contentArea: CGRect {
    CGRect(x: collectionView.frame.minX + collectionView.adjustedContentInset.left, y: 0, width: contentWidth, height: bounds.height)
  }

  private var scale: CGFloat {
    let scale = traitCollection.displayScale
    return scale > 0 ? scale : 3
  }

  private var geometry: GridGeometry {
    GridGeometry(width: contentWidth, level: layout.level, count: ids.count)
  }

  /// The bars' and the home indicator's insets, without the lift below.
  private var systemInsets: (top: CGFloat, bottom: CGFloat) {
    let adjusted = collectionView.adjustedContentInset
    let own = collectionView.contentInset
    return (adjusted.top - own.top, adjusted.bottom - own.bottom)
  }

  /// Content shorter than the space between the bars is pushed down to sit at the bottom, against
  /// the newest, as Photos keeps a short library: the list's own top inset makes up the difference.
  private func applyLift() {
    // Mid-pinch the lift waits for the density the pinch settles on.
    guard zoom == nil else {
      return
    }
    let system = systemInsets
    // Photos keeps a short library against the newest at the bottom, but rests its densest grid at
    // the top, under the title.
    let lift = levelIndex == densestLevel ? 0 : ZoomMath.lift(geometry, height: collectionView.bounds.height, insetTop: system.top, insetBottom: system.bottom)
    if abs(collectionView.contentInset.top - lift) > 0.5 {
      collectionView.contentInset.top = lift
    }
  }

  private var topBound: CGFloat {
    -collectionView.adjustedContentInset.top
  }

  private var bottomBound: CGFloat {
    let inset = collectionView.adjustedContentInset
    return max(-inset.top, geometry.height + inset.bottom - collectionView.bounds.height)
  }

  private func setOffset(_ y: CGFloat) {
    collectionView.place(min(bottomBound, max(topBound, y)))
  }

  private func pinToEnd() {
    guard zoom == nil, !ids.isEmpty, collectionView.bounds.height > 0, window != nil else {
      return
    }
    collectionView.layoutIfNeeded()
    let y = bottomBound
    if abs(collectionView.contentOffset.y - y) > 0.5 {
      collectionView.place(y)
    }
  }

  /// The tile in the middle of what shows, and where on the screen it is, to keep it there while
  /// the grid is laid out again.
  private func centerItem() -> (index: Int, y: CGFloat)? {
    let g = geometry
    guard !ids.isEmpty, g.pitch > 0 else {
      return nil
    }
    let inset = collectionView.adjustedContentInset
    let middle = (inset.top + collectionView.bounds.height - inset.bottom) / 2
    let row = min(g.rows - 1, max(0, Int((collectionView.contentOffset.y + middle) / g.pitch)))
    return (min(ids.count - 1, row * g.columns + g.columns / 2), middle)
  }

  private func keep(_ anchor: (index: Int, y: CGFloat)) {
    setOffset(geometry.frame(at: anchor.index).midY - anchor.y)
    collectionView.layoutIfNeeded()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    reportVisible()
  }

  func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    zoom == nil && collectionView.mayScrollToTop()
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    pinnedToEnd = false
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    if !decelerate {
      pinnedToEnd = abs(scrollView.contentOffset.y - bottomBound) < 1
      warmSoon()
    }
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    pinnedToEnd = abs(scrollView.contentOffset.y - bottomBound) < 1
    warmSoon()
  }

  private var warmToken = 0

  /// Once the grid holds still, the thumbnails a pinch could show around the middle of the screen
  /// are fetched, small: the densest grid's worth, so whichever density a pinch reaches, its tiles
  /// have a picture at once rather than a blank square while PhotoKit answers.
  private func warmSoon() {
    warmToken += 1
    let token = warmToken
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
      guard let self, self.warmToken == token, self.zoom == nil, !self.collectionView.isDragging,
        !self.collectionView.isDecelerating, let densest = self.levels.last, let middle = self.centerItem()
      else {
        return
      }
      let dense = GridGeometry(width: self.contentWidth, level: densest, count: self.localIDs.count)
      let rows = Int(ceil(self.collectionView.bounds.height / max(1, dense.pitch) * 1.2))
      let reach = rows / 2 * dense.columns + dense.columns
      let first = max(0, middle.index - reach)
      let last = min(self.localIDs.count - 1, middle.index + reach)
      guard first <= last else {
        return
      }
      self.thumbnails.warm(Array(self.localIDs[first...last]), pixels: dense.tile * self.scale)
    }
  }

  // MARK: - Tiles

  private func content(at index: Int, pixels: CGFloat, radius: CGFloat) -> TileContent {
    TileContent(
      id: index < ids.count ? ids[index] : "",
      localID: localIDs[index],
      favorite: index < favorites.count && favorites[index],
      duration: index < durations.count ? durations[index] : "",
      radius: radius,
      fit: aspectFit,
      pixels: pixels,
      thumbhash: index < thumbhashes.count ? thumbhashes[index] : nil,
      backup: backupBadges[localIDs[index]],
      note: index < notes.count ? notes[index] : ""
    )
  }

  /// The runner's queue, read again at most twice a second as it moves, for the tiles' clouds.
  private func refreshBadgesSoon() {
    guard !badgesPending else {
      return
    }
    badgesPending = true
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.5) { [weak self] in
      let badges = BackupEngine.shared.store.badges()
      DispatchQueue.main.async {
        guard let self else {
          return
        }
        self.badgesPending = false
        if badges != self.backupBadges {
          self.backupBadges = badges
          self.refreshVisibleTiles()
        }
      }
    }
  }

  private func configure(_ cell: GridCell, at index: Int) {
    guard index < localIDs.count, index < ids.count else {
      return
    }
    cell.tile.show(content(at: index, pixels: geometry.tile * scale, radius: layout.level.radius), thumbnails: thumbnails)
    cell.tile.setSelecting(selecting, selected: selectedIDs.contains(ids[index]))
    cell.alpha = ids[index] == hiddenID ? 0 : 1
    let video = index < durations.count && !durations[index].isEmpty
    let note = index < notes.count ? notes[index] : ""
    cell.accessibilityLabel = (video ? "Video" : "Photo") + (note.isEmpty ? "" : ", \(note) left")
    cell.accessibilityTraits = selecting && selectedIDs.contains(ids[index]) ? [.image, .selected] : .image
  }

  /// An edited photo's tile is drawn again from the library: what was held of it is the old picture.
  private func photoEdited(_ localID: String) {
    thumbnails.forget(localID)
    for case let cell as GridCell in collectionView.visibleCells where cell.tile.content?.localID == localID {
      cell.tile.reset()
      if let indexPath = collectionView.indexPath(for: cell) {
        configure(cell, at: indexPath.item)
      }
    }
  }

  private func refreshVisibleTiles() {
    for case let cell as GridCell in collectionView.visibleCells {
      if let indexPath = collectionView.indexPath(for: cell) {
        configure(cell, at: indexPath.item)
      }
    }
  }

  func collectionView(
    _ collectionView: UICollectionView,
    viewForSupplementaryElementOfKind kind: String,
    at indexPath: IndexPath
  ) -> UICollectionReusableView {
    let view = collectionView.dequeueReusableSupplementaryView(ofKind: kind, withReuseIdentifier: MonthLabelView.reuse, for: indexPath)
    (view as? MonthLabelView)?.text = indexPath.item < layout.shownMarks.count ? layout.shownMarks[indexPath.item].text : nil
    return view
  }

  func numberOfSections(in collectionView: UICollectionView) -> Int {
    1
  }

  // The list as last applied: `ids` can be newer for the moment between a prop and `apply`.
  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    localIDs.count
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: GridCell.reuse, for: indexPath)
    if let cell = cell as? GridCell {
      configure(cell, at: indexPath.item)
    }
    return cell
  }

  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
    let wanted = indexPaths.compactMap { $0.item < localIDs.count ? localIDs[$0.item] : nil }
    thumbnails.startCaching(wanted, pixels: geometry.tile * scale)
  }

  func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt indexPaths: [IndexPath]) {
    let unwanted = indexPaths.compactMap { $0.item < localIDs.count ? localIDs[$0.item] : nil }
    thumbnails.stopCaching(unwanted, pixels: geometry.tile * scale)
  }

  // MARK: - Tapping

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    collectionView.deselectItem(at: indexPath, animated: false)
    let index = indexPath.item
    guard index < ids.count, zoom == nil else {
      return
    }
    if selecting {
      onToggle(["id": ids[index]])
    } else {
      open(index)
    }
  }

  private func open(_ index: Int) {
    guard index < ids.count else {
      return
    }
    var payload: [String: Any] = ["id": ids[index]]
    if let rect = windowRect(index) {
      payload["x"] = Double(rect.minX)
      payload["y"] = Double(rect.minY)
      payload["width"] = Double(rect.width)
      payload["height"] = Double(rect.height)
    }
    onOpen(payload)
  }

  private func windowRect(_ index: Int) -> CGRect? {
    guard let cell = collectionView.cellForItem(at: IndexPath(item: index, section: 0)) else {
      return nil
    }
    return cell.convert(cell.bounds, to: nil)
  }

  /// The grid's geometry as UIKit has it, for a diagnostics report: what a recording can't show.
  func diagnostics() -> [String: Any] {
    func insets(_ value: UIEdgeInsets) -> [Double] {
      [Double(value.top), Double(value.left), Double(value.bottom), Double(value.right)]
    }
    let frame = convert(bounds, to: nil)
    return [
      "bounds": [Double(bounds.width), Double(bounds.height)],
      "frameInWindow": [Double(frame.minX), Double(frame.minY), Double(frame.width), Double(frame.height)],
      "window": [Double(window?.bounds.width ?? 0), Double(window?.bounds.height ?? 0)],
      "safeArea": insets(safeAreaInsets),
      "adjustedContentInset": insets(collectionView.adjustedContentInset),
      "contentInset": insets(collectionView.contentInset),
      "contentSize": [Double(collectionView.contentSize.width), Double(collectionView.contentSize.height)],
      "contentOffset": Double(collectionView.contentOffset.y),
      "bottomBound": Double(bottomBound),
      "pinnedToEnd": pinnedToEnd,
      "indicatorInsets": insets(collectionView.verticalScrollIndicatorInsets),
      "contentWidth": Double(contentWidth),
      "foreignMoves": collectionView.foreignMoves,
      "count": ids.count,
      "level": levelIndex,
      "columns": layout.level.columns,
      "tile": Double(geometry.tile),
      "pitch": Double(geometry.pitch),
      "lastPinch": lastPinch,
      "traceColumns": Self.traceColumns,
      "trace": trace,
    ]
  }

  /// Where a photo's tile is in the window, for the viewer to fly it home; a tile out of sight is
  /// scrolled into the middle first, as Photos keeps the grid on the photo being viewed.
  func tileRect(_ id: String) -> [String: Double]? {
    guard let index = indexOf[id], zoom == nil else {
      return nil
    }
    let frame = geometry.frame(at: index)
    let inset = collectionView.adjustedContentInset
    let top = collectionView.contentOffset.y + inset.top
    let bottom = collectionView.contentOffset.y + collectionView.bounds.height - inset.bottom
    if frame.minY < top || frame.maxY > bottom {
      setOffset(frame.midY - (inset.top + collectionView.bounds.height - inset.bottom) / 2)
      collectionView.layoutIfNeeded()
      pinnedToEnd = abs(collectionView.contentOffset.y - bottomBound) < 1
    }
    guard let rect = windowRect(index) else {
      return nil
    }
    return ["x": Double(rect.minX), "y": Double(rect.minY), "width": Double(rect.width), "height": Double(rect.height)]
  }

  // MARK: - Long press

  func collectionView(
    _ collectionView: UICollectionView,
    contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
    point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard !selecting, zoom == nil, indexPaths.count == 1, let index = indexPaths.first?.item, index < ids.count else {
      return nil
    }
    let id = ids[index]
    let localID = localIDs[index]
    let favorite = index < favorites.count && favorites[index]
    // Most of the menu's actions are the photo library's; a photo only on the server can be
    // favorited, saved to the phone and deleted there.
    let remote = GridThumbnails.isRemote(localID)
    let trash = self.trash
    let isBacked = index < backed.count && backed[index]
    let badge = backupBadges[localID]
    let actions: UIContextMenuActionProvider = { [weak self] _ in
      self?.menu(id: id, favorite: favorite, remote: remote, trash: trash, backed: isBacked, backup: badge)
    }
    return UIContextMenuConfiguration(
      identifier: id as NSString,
      previewProvider: { [weak self] in
        self?.preview(localID)
      },
      actionProvider: actions
    )
  }

  func collectionView(
    _ collectionView: UICollectionView,
    willPerformPreviewActionForMenuWith configuration: UIContextMenuConfiguration,
    animator: UIContextMenuInteractionCommitAnimating
  ) {
    guard let key = configuration.identifier as? NSString, let index = indexOf[key as String] else {
      return
    }
    animator.preferredCommitStyle = .dismiss
    animator.addCompletion { [weak self] in
      self?.open(index)
    }
  }

  /// The whole photo at its own shape, as large as fits above the menu.
  private func preview(_ localID: String) -> UIViewController? {
    let ratio: CGFloat
    if let asset = thumbnails.asset(localID) {
      ratio = CGFloat(max(1, asset.pixelWidth)) / CGFloat(max(1, asset.pixelHeight))
    } else if let thumbnail = thumbnails.cached(localID), thumbnail.size.height > 0 {
      // A photo only on the server: its thumbnail has its shape.
      ratio = thumbnail.size.width / thumbnail.size.height
    } else {
      return nil
    }
    let screen = window?.bounds.size ?? bounds.size
    let maxWidth = screen.width - 32
    let maxHeight = screen.height * 0.55
    let size = ratio > maxWidth / maxHeight
      ? CGSize(width: maxWidth, height: maxWidth / ratio)
      : CGSize(width: maxHeight * ratio, height: maxHeight)
    let controller = PreviewController(image: thumbnails.cached(localID), size: size)
    thumbnails.requestLarge(localID, size: CGSize(width: size.width * scale, height: size.height * scale)) { [weak controller] image in
      controller?.show(image)
    }
    return controller
  }

  private func menu(id: String, favorite: Bool, remote: Bool, trash: Bool, backed: Bool, backup: String?) -> UIMenu {
    func action(
      _ title: String,
      _ symbol: String?,
      _ name: String,
      destructive: Bool = false,
      disabled: Bool = false,
      album: String? = nil
    ) -> UIAction {
      UIAction(
        title: title,
        image: symbol.flatMap { UIImage(systemName: $0) },
        attributes: destructive ? .destructive : disabled ? .disabled : []
      ) { [weak self] _ in
        var payload: [String: Any] = ["id": id, "action": name]
        if let album {
          payload["album"] = album
        }
        self?.onMenu(payload)
      }
    }
    if trash {
      return UIMenu(children: [
        UIMenu(options: .displayInline, children: [action("Recover", "arrow.uturn.backward", "recover")]),
        UIMenu(options: .displayInline, children: [action("Delete Permanently", "trash", "deleteForever", destructive: true)]),
      ])
    }
    if theirIDs.contains(id) {
      return UIMenu(children: [
        UIMenu(options: .displayInline, children: [action("Save to Library", "square.and.arrow.down", "save")]),
      ] + (removesTheirs ? [UIMenu(options: .displayInline, children: [action("Remove from Album", "minus.circle", "removeFromAlbum")])] : []))
    }
    let favoriting = favorite ? action("Unfavorite", "heart.slash", "unfavorite") : action("Favorite", "heart", "favorite")
    let deleting = UIMenu(options: .displayInline, children: [
      action("Delete", "trash", "delete", destructive: true),
    ])
    // Signed in, Imagery's albums with a new one first; signed out, the iPhone's own.
    let albums = albumIDs.indices.map { i in
      action(i < albumTitles.count ? albumTitles[i] : "", albumIDs[i] == "new" ? "plus" : nil, "album", album: albumIDs[i])
    }
    // Archiving is the server's, so it is offered once there is one, as Google Photos offers it.
    let archiving: [UIMenuElement] = serverURL == nil
      ? []
      : [archived ? action("Unarchive", "archivebox", "unarchive") : action("Archive", "archivebox", "archive")]
    let adding = UIMenu(
      options: .displayInline,
      children: (albums.isEmpty ? [] : [UIMenu(title: "Add to Album", image: UIImage(systemName: "rectangle.stack.badge.plus"), children: albums)]) + archiving
    )
    if remote {
      // A photo only on the server can be saved back to this iPhone, Live Photo and all.
      return UIMenu(children: [
        UIMenu(options: .displayInline, children: [
          action("Share", "square.and.arrow.up", "share"),
          favoriting,
          action("Download to iPhone", "square.and.arrow.down", "download"),
        ]),
        adding,
        deleting,
      ])
    }
    let copies = UIMenu(options: .displayInline, preferredElementSize: .medium, children: [
      action("Copy", "doc.on.doc", "copy"),
      action("Duplicate", "plus.square.on.square", "duplicate"),
    ])
    // Once there is a server: a photo safely on it can leave this iPhone and stay there, one still
    // going up says so, and any other can be backed up by hand, whether backup is on or off.
    var device: [UIMenuElement] = []
    if serverURL != nil {
      if backed {
        device.append(action("Remove from iPhone", "iphone.slash", "removeLocal"))
      } else if backup == "queued" || backup == "uploading" {
        device.append(action(backup == "uploading" ? "Backing Up…" : "Waiting to Back Up", "icloud.and.arrow.up", "backup", disabled: true))
      } else {
        device.append(action("Back Up", "icloud.and.arrow.up", "backup"))
      }
    }
    let sharing = UIMenu(options: .displayInline, children: [
      action("Share", "square.and.arrow.up", "share"),
      favoriting,
    ] + device)
    return UIMenu(children: [copies, sharing, adding, deleting])
  }

  // MARK: - Pinch

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === pinch {
      return zoom == nil && settleLink == nil && !selecting && !ids.isEmpty && levels.count > 1
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    gestureRecognizer === pinch && otherGestureRecognizer === collectionView.panGestureRecognizer
  }

  @objc private func pinched(_ recognizer: UIPinchGestureRecognizer) {
    switch recognizer.state {
    case .began:
      stage.frame = contentArea
      finger = (recognizer.scale, recognizer.location(in: stage), recognizer.numberOfTouches)
      beginZoom(at: recognizer.location(in: stage), scale: recognizer.scale)
    case .changed:
      finger = (recognizer.scale, recognizer.location(in: stage), recognizer.numberOfTouches)
      updateZoom(scale: recognizer.scale)
    case .ended:
      endZoom(velocity: recognizer.velocity)
    case .cancelled, .failed:
      endZoom(velocity: 0)
    default:
      break
    }
  }

  private func beginZoom(at focal: CGPoint, scale: CGFloat) {
    guard zoom == nil, levels.count > 1, !ids.isEmpty, levelIndex < levels.count else {
      return
    }
    // The scroll the pinch began over stops where it stands.
    collectionView.panGestureRecognizer.isEnabled = false
    collectionView.panGestureRecognizer.isEnabled = true
    let offset = collectionView.contentOffset.y
    collectionView.setContentOffset(CGPoint(x: -collectionView.adjustedContentInset.left, y: offset), animated: false)
    collectionView.isScrollEnabled = false
    pinnedToEnd = false
    backdrop.isHidden = false

    let width = contentWidth
    let geometries = levels.map { GridGeometry(width: width, level: $0, count: ids.count) }
    let inset = systemInsets
    let plan = ZoomMath.plan(
      geometries: geometries,
      base: levelIndex,
      count: ids.count,
      focal: focal,
      offset: offset,
      height: collectionView.bounds.height,
      insetTop: inset.top,
      insetBottom: inset.bottom,
      topAligned: densestLevel
    )
    let pitches = geometries.map(\.pitch)
    zoom = Zoom(
      plan: plan,
      geometries: geometries,
      pitches: pitches,
      size: ZoomMath.rubberBanded(pitches[levelIndex] * scale, pitches),
      point: plan.anchors[levelIndex]
    )
    trace = []
    traceStart = CACurrentMediaTime()
    collectionView.clock = traceStart
    collectionView.forgetMoves()
    collectionView.quietUntil = .infinity
    lastPinch = [
      "bounds": [Double(bounds.width), Double(bounds.height)],
      "contentSize": [Double(collectionView.contentSize.width), Double(collectionView.contentSize.height)],
      "count": ids.count,
      "focal": [Double(focal.x), Double(focal.y)],
      "base": levelIndex,
      "offset": Double(offset),
      "insets": [Double(inset.top), Double(inset.bottom)],
      "offsets": plan.offsets.map { Double($0) },
      "anchors": plan.anchors.map { [Double($0.x), Double($0.y)] },
      "pitches": pitches.map { Double($0) },
    ]
    ensureGhost(levelIndex)
    ensureGhost(levelIndex - 1)
    ensureGhost(levelIndex + 1)
    render()
  }

  /// Scaled about where the pinch began, as Photos does: moving the fingers doesn't move the grid.
  private func updateZoom(scale: CGFloat) {
    guard var zoom else {
      return
    }
    zoom.size = ZoomMath.rubberBanded(zoom.pitches[zoom.plan.base] * scale, zoom.pitches)
    self.zoom = zoom
    render()
  }

  private func endZoom(velocity: CGFloat) {
    guard let zoom, settleLink == nil else {
      return
    }
    let last = zoom.pitches.count - 1
    let position = ZoomMath.position(zoom.size, zoom.pitches)
    var target = Int(position.rounded())
    // Closing the fingers is toward the denser grids, the higher densities.
    if velocity < -Self.flick {
      target = Int(ceil(position - 0.001))
    } else if velocity > Self.flick {
      target = Int(floor(position + 0.001))
    }
    settleTarget = min(last, max(0, target))
    lastPinch["released"] = ["position": Double(position), "velocity": Double(velocity), "target": settleTarget]
    settleFrom = zoom.size
    settleStart = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(settleStep))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    settleLink = link
  }

  /// A critically damped spring from where the pinch let go to the chosen density at rest. Only the
  /// size springs: where each density is drawn follows from it (`drift`), so at rest it is home.
  @objc private func settleStep() {
    guard var zoom else {
      settleLink?.invalidate()
      settleLink = nil
      return
    }
    let t = CGFloat(CACurrentMediaTime() - settleStart)
    let omega = Self.settleStiffness
    let size = zoom.pitches[settleTarget]
    zoom.size = size + (settleFrom - size) * (1 + omega * t) * exp(-omega * t)
    self.zoom = zoom
    let close = abs(zoom.size - size) < 0.05
    if t >= Self.settleLongest || close {
      settleLink?.invalidate()
      settleLink = nil
      commitZoom(settleTarget)
    } else {
      render()
    }
  }

  private func layerView(_ level: Int) -> GhostLevel? {
    zoom == nil ? nil : ghosts[level]
  }

  /// Each density the pinch is between is drawn: the sparser one in front, fading out across the
  /// middle of the way, over the denser one, opaque behind it, their cells on the same lines.
  private func render() {
    guard let zoom else {
      return
    }
    let count = zoom.pitches.count
    let position = ZoomMath.position(zoom.size, zoom.pitches)
    let front = min(Int(floor(position)), count - 1)
    let back = min(front + 1, count - 1)
    let fade = min(1, max(0, (position - CGFloat(front) - ZoomMath.crossfadeFrom) / (ZoomMath.crossfadeTo - ZoomMath.crossfadeFrom)))
    ensureGhost(front)
    ensureGhost(back)
    let moved = drift(position, zoom: zoom)
    let point = CGPoint(x: zoom.point.x + moved.x, y: zoom.point.y + moved.y)
    // Where the front has drawn in from the screen's sides, the back, never smaller than the
    // screen, is kept filling them; both move together, so their cells stay on the same lines.
    // Nothing while the front is at rest and fills the screen itself, and a few points at most.
    let shift = back == front ? 0 : sideShift(back, zoom: zoom, point: point) * leftRest(front, zoom: zoom)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    var row: [Double] = [
      (CACurrentMediaTime() - traceStart) * 1000, settleLink == nil ? 0 : 1,
      Double(finger.scale), Double(finger.point.x), Double(finger.point.y), Double(finger.touches),
      Double(zoom.size), Double(point.x), Double(point.y), Double(position), Double(fade), Double(shift),
    ]
    for level in back == front ? [front, -1] : [front, back] {
      guard level >= 0, let view = layerView(level) else {
        row += [-1, 0, 0, 0, 0, -1, -1]
        continue
      }
      let placed = placement(level, zoom: zoom, point: point, shift: shift)
      let rows = view.rows
      row += [
        Double(level), Double(level == front ? 1 - fade : 1), Double(placed.scale),
        Double(placed.transform.tx), Double(placed.transform.ty),
        Double(rows?.lowerBound ?? -1), Double(rows?.upperBound ?? -1),
      ]
    }
    if trace.count < Self.traceLimit {
      trace.append(row.map { ($0 * 100).rounded() / 100 })
    }
    for level in 0..<count {
      guard let view = layerView(level) else {
        continue
      }
      let alpha: CGFloat = level == front ? 1 - fade : (level == back ? 1 : 0)
      view.isHidden = alpha <= 0
      guard !view.isHidden else {
        continue
      }
      let placed = placement(level, zoom: zoom, point: point, shift: shift)
      view.alpha = alpha
      view.layer.zPosition = level == front ? 1 : 0
      view.transform = placed.transform
      // A quarter of a screen beyond what shows, so the rows coming in have their pictures.
      let margin = bounds.height * 0.25 / placed.scale
      view.cover(from: placed.top - margin, to: placed.bottom + margin)
    }
    CATransaction.commit()
  }

  /// How far the grid has moved from the pinch's point: each density at rest lies where it will be
  /// laid out (its anchor), and between two the move follows the cell size, so a density is home
  /// the moment it alone shows and nothing jumps into place at the end. Shared out by size rather
  /// than by position, the back's edges travel in straight lines to the screen's and never come
  /// inside it on the way. The density the pinch began on starts exactly where it was.
  private func drift(_ position: CGFloat, zoom: Zoom) -> CGPoint {
    let last = zoom.pitches.count - 1
    let p = min(CGFloat(last), max(0, position))
    let i = min(Int(floor(p)), max(0, last - 1))
    let from = zoom.plan.anchors[i]
    let to = zoom.plan.anchors[min(i + 1, last)]
    let span = last == 0 ? 0 : zoom.pitches[i] - zoom.pitches[i + 1]
    let size = min(zoom.pitches[i], max(last == 0 ? zoom.size : zoom.pitches[i + 1], zoom.size))
    let t = span > 0 ? (zoom.pitches[i] - size) / span : 0
    return CGPoint(
      x: from.x + (to.x - from.x) * t - zoom.point.x,
      y: from.y + (to.y - from.y) * t - zoom.point.y
    )
  }

  /// How far the front density has drawn in from its rest, 0 to 1 across its part of the pinch.
  private func leftRest(_ level: Int, zoom: Zoom) -> CGFloat {
    guard level + 1 < zoom.pitches.count else {
      return 0
    }
    let k = zoom.size / zoom.pitches[level]
    let smallest = zoom.pitches[level + 1] / zoom.pitches[level]
    return min(1, max(0, (1 - k) / (1 - smallest)))
  }

  /// How far a density larger than the screen has to move sideways to fill it from side to side.
  private func sideShift(_ level: Int, zoom: Zoom, point: CGPoint) -> CGFloat {
    let k = max(0.01, zoom.size / zoom.pitches[level])
    let anchor = zoom.plan.anchors[level]
    let leftEdge = k * anchor.x
    let width = stage.bounds.width
    let rightEdge = width - k * (width - anchor.x)
    let x = min(max(point.x, min(leftEdge, rightEdge)), max(leftEdge, rightEdge))
    return x - point.x
  }

  /// Draws a density at the pinch's scale with its anchor under `point`, moved sideways by `shift`,
  /// and says which of its content the screen then shows, top to bottom.
  private func placement(_ level: Int, zoom: Zoom, point: CGPoint, shift: CGFloat) -> (transform: CGAffineTransform, scale: CGFloat, top: CGFloat, bottom: CGFloat) {
    let k = max(0.01, zoom.size / zoom.pitches[level])
    let anchor = zoom.plan.anchors[level]
    let offset = zoom.plan.offsets[level]
    let center = CGPoint(x: stage.bounds.midX, y: stage.bounds.midY)
    let x = point.x + shift
    let y = point.y
    // A view scales about its centre, so the translation carries the centre's share.
    let transform = CGAffineTransform(
      a: k, b: 0, c: 0, d: k,
      tx: x - center.x - k * (anchor.x - center.x),
      ty: y - center.y - k * (anchor.y - center.y)
    )
    // A screen point s shows the layer's point anchor + (s - y) / k, which is content at + offset.
    let top = offset + anchor.y - y / k
    let bottom = offset + anchor.y + (bounds.height - y) / k
    return (transform, k, top, bottom)
  }

  private func ensureGhost(_ level: Int) {
    guard let zoom, level >= 0, level < zoom.pitches.count, level < levels.count, ghosts[level] == nil else {
      return
    }
    // A density the pinch is heading for leaves out a last row it can't fill, as Photos does: it
    // appears once the grid is laid out at that density, and the row the pinch began with fades.
    let ids = self.ids
    let geometry = zoom.geometries[level]
    let partial = ids.count % geometry.columns
    let drawn = level == zoom.plan.base || ids.count < geometry.columns ? ids.count : ids.count - partial
    let localIDs = self.localIDs
    let favorites = self.favorites
    let durations = self.durations
    let notes = self.notes
    let thumbhashes = self.thumbhashes
    let fit = aspectFit
    let radius = levels[level].radius
    let pixels = geometry.tile * scale
    let ghost = GhostLevel(
      frame: stage.bounds,
      geometry: geometry,
      offset: zoom.plan.offsets[level],
      count: drawn,
      thumbnails: thumbnails
    ) { index in
      TileContent(
        id: ids[index],
        localID: localIDs[index],
        favorite: index < favorites.count && favorites[index],
        duration: index < durations.count ? durations[index] : "",
        radius: radius,
        fit: fit,
        pixels: pixels,
        thumbhash: index < thumbhashes.count ? thumbhashes[index] : nil,
        note: index < notes.count ? notes[index] : ""
      )
    }
    stage.addSubview(ghost)
    ghosts[level] = ghost
  }

  /// The grid takes the chosen density's place: laid out at it, scrolled where its layer was drawn,
  /// in the same frame as the layers go, so nothing moves.
  private func commitZoom(_ target: Int) {
    guard let zoom else {
      return
    }
    self.zoom = nil
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if target != zoom.plan.base, target < levels.count {
      levelIndex = target
      layout.level = levels[target]
      collectionView.layoutIfNeeded()
      applyLift()
      collectionView.place(zoom.plan.offsets[target])
      collectionView.layoutIfNeeded()
      refreshVisibleTiles()
    }
    for ghost in ghosts.values {
      ghost.dispose()
    }
    ghosts = [:]
    backdrop.isHidden = true
    collectionView.isScrollEnabled = true
    collectionView.quietUntil = CACurrentMediaTime() + Self.quietAfterPinch
    pinnedToEnd = abs(collectionView.contentOffset.y - bottomBound) < 1
    let firstCell = collectionView.indexPathsForVisibleItems.min()
    let firstFrame = firstCell.flatMap { collectionView.cellForItem(at: $0) }.map { $0.convert($0.bounds, to: self) }
    lastPinch["committed"] = [
      "ms": Double((CACurrentMediaTime() - traceStart) * 1000),
      "target": target,
      "plannedOffset": Double(zoom.plan.offsets[min(target, zoom.plan.offsets.count - 1)]),
      "contentOffset": Double(collectionView.contentOffset.y),
      "contentSize": [Double(collectionView.contentSize.width), Double(collectionView.contentSize.height)],
      "adjustedContentInset": [Double(collectionView.adjustedContentInset.top), Double(collectionView.adjustedContentInset.bottom)],
      "firstVisibleItem": firstCell?.item ?? -1,
      "firstVisibleFrame": firstFrame.map { [Double($0.minX), Double($0.minY), Double($0.width), Double($0.height)] } ?? [],
    ] as [String: Any]
    CATransaction.commit()
    if target != zoom.plan.base {
      onLevel(["level": target])
    }
    updateMarks()
    reportVisible()
    setNeedsLayout()
    warmSoon()
  }

  /// Puts the grid back at once, as it was before the pinch, when what it shows changes under it.
  private func cancelZoom() {
    settleLink?.invalidate()
    settleLink = nil
    if let zoom {
      commitZoom(zoom.plan.base)
    }
  }
}
