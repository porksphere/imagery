import UIKit

/// One density of the grid, as TypeScript configures it: columns, the gap between tiles, and the
/// tiles' corner radius, in points.
struct GridLevel: Equatable {
  var columns: Int
  var gap: CGFloat
  var radius: CGFloat
}

/// Where a density puts each tile across a given width. Tiles sit at whole multiples of the pitch,
/// so the last column ends exactly at the edge, and every row is one pitch, gap included.
struct GridGeometry {
  let columns: Int
  let gap: CGFloat
  let tile: CGFloat
  let pitch: CGFloat
  let rows: Int

  init(width: CGFloat, level: GridLevel, count: Int) {
    columns = max(1, level.columns)
    gap = level.gap
    tile = max(1, (width - level.gap * CGFloat(columns - 1)) / CGFloat(columns))
    pitch = tile + level.gap
    rows = (count + columns - 1) / columns
  }

  var height: CGFloat { CGFloat(rows) * pitch }

  func frame(at index: Int) -> CGRect {
    CGRect(x: CGFloat(index % columns) * pitch, y: CGFloat(index / columns) * pitch, width: tile, height: tile)
  }
}

/// Where a month begins in the grid, and its label ("Jul 2023") with the width it is drawn at.
struct GridMark: Equatable {
  let index: Int
  let text: String
  var width: CGFloat = 0
}

/// Months and days of the photos' dates, in the phone's time zone, fast enough to run over a whole
/// library as it is read.
enum GridMonths {
  /// The first photo of each month, with the month's label, for photos in date order.
  static func marks(_ dates: [Double]) -> [GridMark] {
    guard !dates.isEmpty else {
      return []
    }
    let formatter = DateFormatter()
    formatter.setLocalizedDateFormatFromTemplate("MMMyyyy")
    var marks: [GridMark] = []
    var previous = Int.min
    for (index, ms) in dates.enumerated() {
      let month = monthKey(ms)
      if month != previous {
        previous = month
        let text = formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
        marks.append(GridMark(index: index, text: text, width: MonthLabelView.width(of: text)))
      }
    }
    return marks
  }

  /// The local day, as days since 1970.
  static func day(_ ms: Double) -> Int {
    let seconds = ms / 1000
    let local = seconds + Double(TimeZone.current.secondsFromGMT(for: Date(timeIntervalSince1970: seconds)))
    return Int(floor(local / 86400))
  }

  /// The local month, as year * 12 + month, from the day by Howard Hinnant's civil-from-days.
  static func monthKey(_ ms: Double) -> Int {
    let z = day(ms) + 719_468
    let era = (z >= 0 ? z : z - 146_096) / 146_097
    let doe = z - era * 146_097
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    let mp = (5 * doy + 2) / 153
    let month = mp < 10 ? mp + 3 : mp - 9
    let year = yoe + era * 400 + (month <= 2 ? 1 : 0)
    return year * 12 + month - 1
  }
}

/// A month's label on the densest grid, as Photos marks a zoomed-out library: at the left edge of
/// the row the month begins on, the month in white and the year in grey, on a dark capsule.
final class MonthLabelView: UICollectionReusableView {
  static let reuse = "month"
  static let height: CGFloat = 28
  private static let padding: CGFloat = 12
  private static let font = UIFont.systemFont(ofSize: 17, weight: .semibold)
  private let label = UILabel()

  static func width(of text: String) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: font]).width) + padding * 2
  }

  var text: String? {
    didSet {
      guard let text else {
        label.attributedText = nil
        return
      }
      let styled = NSMutableAttributedString(string: text, attributes: [.font: Self.font, .foregroundColor: UIColor.white])
      // The year, wherever the locale puts it, in grey.
      if let year = text.range(of: "\\d{4}", options: .regularExpression) {
        styled.addAttribute(.foregroundColor, value: UIColor.white.withAlphaComponent(0.55), range: NSRange(year, in: text))
      }
      label.attributedText = styled
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = UIColor.black.withAlphaComponent(0.6)
    layer.cornerCurve = .continuous
    label.textAlignment = .center
    addSubview(label)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
    label.frame = bounds
  }
}

/// The grid's layout: square tiles at one density, oldest first, row after row.
final class GridLayout: UICollectionViewLayout {
  static let monthKind = "month"
  /// From the left edge, and the least room kept between one label and the next.
  private static let markInset: CGFloat = 12
  private static let markSpacing: CGFloat = 6

  /// Where each month begins, drawn only while `showsMarks`.
  var marks: [GridMark] = [] {
    didSet {
      if marks != oldValue {
        invalidateLayout()
      }
    }
  }
  /// The marks drawn at this density: down the grid, each that clears the one above it, as Photos
  /// skips the months too close to the last it labelled.
  private(set) var shownMarks: [GridMark] = []
  var showsMarks = false {
    didSet {
      if showsMarks != oldValue {
        invalidateLayout()
      }
    }
  }

  var level = GridLevel(columns: 3, gap: 0, radius: 0) {
    didSet {
      if level != oldValue {
        invalidateLayout()
      }
    }
  }

  private(set) var geometry = GridGeometry(width: 0, level: GridLevel(columns: 3, gap: 0, radius: 0), count: 0)
  private var count = 0

  override func prepare() {
    super.prepare()
    guard let collectionView else {
      return
    }
    count = collectionView.numberOfSections > 0 ? collectionView.numberOfItems(inSection: 0) : 0
    geometry = GridGeometry(width: width(of: collectionView), level: level, count: count)
    shownMarks = []
    if showsMarks, geometry.pitch > 0 {
      var below = -CGFloat.greatestFiniteMagnitude
      for mark in marks where mark.index < count {
        let top = markFrame(mark).minY
        if top >= below {
          shownMarks.append(mark)
          below = top + MonthLabelView.height + Self.markSpacing
        }
      }
    }
  }

  /// On the row the month begins on, centred on it, at the grid's left edge.
  private func markFrame(_ mark: GridMark) -> CGRect {
    let row = CGFloat(mark.index / geometry.columns) * geometry.pitch
    let height = MonthLabelView.height
    return CGRect(x: Self.markInset, y: row + (geometry.tile - height) / 2, width: mark.width, height: height)
  }

  /// Across the list less its insets at the sides, where a column stands beside it.
  private func width(of view: UICollectionView) -> CGFloat {
    max(1, view.bounds.width - view.adjustedContentInset.left - view.adjustedContentInset.right)
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: collectionView.map(width(of:)) ?? 0, height: geometry.height)
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    guard count > 0, geometry.pitch > 0 else {
      return []
    }
    let firstRow = max(0, Int(floor(rect.minY / geometry.pitch)))
    let lastRow = min(geometry.rows - 1, Int(floor(rect.maxY / geometry.pitch)))
    let first = firstRow * geometry.columns
    let last = min(count - 1, (lastRow + 1) * geometry.columns - 1)
    guard firstRow <= lastRow, first <= last else {
      return []
    }
    var result: [UICollectionViewLayoutAttributes] = []
    result.reserveCapacity(last - first + 1)
    for index in first...last {
      let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
      attributes.frame = geometry.frame(at: index)
      result.append(attributes)
    }
    if showsMarks, !shownMarks.isEmpty {
      // A label stands up to a row above and below its own, so the rows either side are looked at.
      let from = max(0, first - geometry.columns)
      let to = last + geometry.columns
      var lower = 0
      var upper = shownMarks.count
      while lower < upper {
        let middle = (lower + upper) / 2
        if shownMarks[middle].index < from {
          lower = middle + 1
        } else {
          upper = middle
        }
      }
      var i = lower
      while i < shownMarks.count, shownMarks[i].index <= to {
        if let attributes = layoutAttributesForSupplementaryView(ofKind: Self.monthKind, at: IndexPath(item: i, section: 0)) {
          result.append(attributes)
        }
        i += 1
      }
    }
    return result
  }

  override func layoutAttributesForSupplementaryView(ofKind elementKind: String, at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard elementKind == Self.monthKind, showsMarks, indexPath.item < shownMarks.count else {
      return nil
    }
    let attributes = UICollectionViewLayoutAttributes(forSupplementaryViewOfKind: elementKind, with: indexPath)
    attributes.frame = markFrame(shownMarks[indexPath.item])
    attributes.zIndex = 1
    return attributes
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    guard indexPath.item < count else {
      return nil
    }
    let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
    attributes.frame = geometry.frame(at: indexPath.item)
    return attributes
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    newBounds.width != (collectionView?.bounds.width ?? newBounds.width)
  }
}

/// The pinch's arithmetic. Densities go from the sparsest (index 0, the largest cells) to the densest.
/// Sizes are cell pitches, tile and gap together, so that two densities drawn at the same pitch
/// have every cell on the same lines; their tiles then differ only by their gaps, under a pixel.
enum ZoomMath {
  /// Past the first and last densities the grid gives, at most by this much, and springs back.
  static let rubber: CGFloat = 0.25
  static let crossfadeFrom: CGFloat = 0.2
  static let crossfadeTo: CGFloat = 0.8

  /// Where a pinch stands, in densities: 1.4 is 40% of the way from density 1 to density 2.
  static func position(_ size: CGFloat, _ pitches: [CGFloat]) -> CGFloat {
    let last = pitches.count - 1
    guard last > 0 else {
      return 0
    }
    if size >= pitches[0] {
      return 0
    }
    if size <= pitches[last] {
      return CGFloat(last)
    }
    for i in 0..<last {
      let a = pitches[i]
      let b = pitches[i + 1]
      if size <= a && size >= b {
        return CGFloat(i) + log(a / size) / log(a / b)
      }
    }
    return 0
  }

  /// The apparent cell size a pinch asks for, given past the ends a little and then held.
  static func rubberBanded(_ size: CGFloat, _ pitches: [CGFloat]) -> CGFloat {
    guard let largest = pitches.first, let smallest = pitches.last else {
      return size
    }
    if size > largest {
      let over = size / largest - 1
      return largest * (1 + rubber * over / (1 + over))
    }
    if size < smallest {
      let under = smallest / size - 1
      return smallest / (1 + rubber * under / (1 + under))
    }
    return size
  }

  struct Plan {
    let base: Int
    /// Per density: the scroll offset its layer is drawn at, and the point of it that sits under
    /// the pinch (in the view's coordinates, at rest).
    let offsets: [CGFloat]
    let anchors: [CGPoint]
  }

  /// Lays each density out around the pinch so that, at the same cell size, its cells fall exactly
  /// on the cells of the density the pinch began on: each cell then crossfades from one photo into
  /// another, as Photos blends them, rather than one grid showing through another. Each density is
  /// scrolled to bring the photo under the pinch to the pinch's row, as far as its content allows,
  /// and anchored at its own cell under the pinch, at the same spot in that cell as the pinch is in
  /// the photo it began on, so at rest a density is never more than half a cell from where it lies.
  /// How far content shorter than the space between the bars is pushed down to sit at the bottom.
  static func lift(_ geometry: GridGeometry, height: CGFloat, insetTop: CGFloat, insetBottom: CGFloat) -> CGFloat {
    max(0, height - insetTop - insetBottom - geometry.height)
  }

  static func plan(
    geometries: [GridGeometry],
    base: Int,
    count: Int,
    focal: CGPoint,
    offset: CGFloat,
    height: CGFloat,
    insetTop: CGFloat,
    insetBottom: CGFloat,
    topAligned: Int = -1
  ) -> Plan {
    let g = geometries[base]
    let contentY = focal.y + offset
    let row = min(max(g.rows - 1, 0), max(0, Int(floor(contentY / g.pitch))))
    let column = min(g.columns - 1, max(0, Int(floor(focal.x / g.pitch))))
    let index = max(0, min(count - 1, row * g.columns + column))
    // Where the pinch is in its cell, in cells (tile and gap). A pinch in the empty space beyond
    // the photos pivots about the nearest of them.
    let u = min(1, max(0, (focal.x - CGFloat(column) * g.pitch) / g.pitch))
    let v = min(1, max(0, (contentY - CGFloat(row) * g.pitch) / g.pitch))
    var offsets: [CGFloat] = []
    var anchors: [CGPoint] = []
    for (j, level) in geometries.enumerated() {
      let ay = CGFloat(index / level.columns) * level.pitch + v * level.pitch
      // Content shorter than the screen sits at the bottom, against the newest, as in Photos, but
      // for the density that rests at the top.
      let end = level.height + insetBottom - height
      let bottom = j == topAligned ? max(-insetTop, end) : end
      let top = min(-insetTop, bottom)
      let at = j == base ? offset : min(bottom, max(top, ay - focal.y))
      offsets.append(at)
      if j == base {
        // The pinch's point itself, or the nearest photo's where it is beyond them.
        anchors.append(CGPoint(x: (CGFloat(column) + u) * g.pitch, y: (CGFloat(row) + v) * g.pitch - offset))
        continue
      }
      let cell = min(level.columns - 1, max(0, Int((focal.x / level.pitch - u).rounded())))
      let line = min(max(level.rows - 1, 0), max(0, Int(((focal.y + at) / level.pitch - v).rounded())))
      anchors.append(CGPoint(
        x: (CGFloat(cell) + u) * level.pitch,
        y: (CGFloat(line) + v) * level.pitch - at
      ))
    }
    return Plan(base: base, offsets: offsets, anchors: anchors)
  }
}
