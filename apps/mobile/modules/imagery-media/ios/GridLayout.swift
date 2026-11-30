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
    geometry = GridGeometry(width: collectionView.bounds.width, level: level, count: count)
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: collectionView?.bounds.width ?? 0, height: geometry.height)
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

/// The pinch's arithmetic. Densities go from the sparsest (index 0, the largest tiles) to the densest.
enum ZoomMath {
  /// Past the first and last densities the grid gives, at most by this much, and springs back.
  static let rubber: CGFloat = 0.25
  static let crossfadeFrom: CGFloat = 0.2
  static let crossfadeTo: CGFloat = 0.8

  /// Where a pinch stands, in densities: 1.4 is 40% of the way from density 1 to density 2.
  static func position(_ size: CGFloat, _ tiles: [CGFloat]) -> CGFloat {
    let last = tiles.count - 1
    guard last > 0 else {
      return 0
    }
    if size >= tiles[0] {
      return 0
    }
    if size <= tiles[last] {
      return CGFloat(last)
    }
    for i in 0..<last {
      let a = tiles[i]
      let b = tiles[i + 1]
      if size <= a && size >= b {
        return CGFloat(i) + log(a / size) / log(a / b)
      }
    }
    return 0
  }

  /// The apparent tile size a pinch asks for, given past the ends a little and then held.
  static func rubberBanded(_ size: CGFloat, _ tiles: [CGFloat]) -> CGFloat {
    guard let largest = tiles.first, let smallest = tiles.last else {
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

  /// Lays each density out around the photo under the pinch: the same photo, at the same spot on
  /// it, under the same point, each density scrolled as far as its content allows toward that.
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
    let u = min(1, max(0, (focal.x - CGFloat(column) * g.pitch) / g.tile))
    let v = min(1, max(0, (contentY - CGFloat(row) * g.pitch) / g.tile))
    var offsets: [CGFloat] = []
    var anchors: [CGPoint] = []
    for (j, level) in geometries.enumerated() {
      let ax = CGFloat(index % level.columns) * level.pitch + u * level.tile
      let ay = CGFloat(index / level.columns) * level.pitch + v * level.tile
      let top = -insetTop
      let bottom = max(top, level.height + insetBottom - height)
      let at = j == base ? offset : min(bottom, max(top, ay - focal.y))
      let anchor = j == base ? focal : CGPoint(x: ax, y: ay - at)
      offsets.append(at)
      anchors.append(anchor)
    }
    return Plan(base: base, offsets: offsets, anchors: anchors)
  }
}
