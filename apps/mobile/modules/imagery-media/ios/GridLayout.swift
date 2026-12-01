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

/// The grid's layout: square tiles at one density, oldest first, row after row.
final class GridLayout: UICollectionViewLayout {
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
    return result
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
    insetBottom: CGFloat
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
      // Content shorter than the screen sits at the bottom, against the newest, as in Photos.
      let bottom = level.height + insetBottom - height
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
