import CoreGraphics
import Foundation

/// An edit of a photo as the editor's screen holds it, and as it is kept with the photo in the
/// photo library (JSON, in the adjustment data) so the editor can take it up again. The names and
/// what each means are fixed once a photo has been saved with them: a new adjustment is a new name.
struct PhotoEdit: Equatable {
  static let formatIdentifier = "com.porksphere.imagery.edit"
  static let formatVersion = "1"

  /// Each adjustment by name, -100 to 100 (0 to 100 for those that only go one way); 0 where absent.
  var adjust: [String: Double] = [:]
  var filter: String?
  /// How much of the filter shows, 0 to 100.
  var filterAmount: Double = 100
  /// The crop's centre and size as fractions of the turned photo.
  var crop = CGRect(x: 0.5, y: 0.5, width: 1, height: 1)
  /// Degrees the crop is turned against the photo, clockwise as seen, -45 to 45.
  var straighten: Double = 0
  /// Quarter turns clockwise, after the flip.
  var turns = 0
  var flip = false
  /// Made over another app's edit, whose picture was all there was to start from: it can't be
  /// taken up again, since Photos would hand back the original it was never made from.
  var over = false

  init() {}

  init(_ dictionary: [String: Any]) {
    if let values = dictionary["adjust"] as? [String: Any] {
      for (name, value) in values {
        if let number = Self.number(value), number != 0 {
          adjust[name] = max(-100, min(100, number))
        }
      }
    }
    filter = dictionary["filter"] as? String
    if let amount = Self.number(dictionary["filterAmount"]) {
      filterAmount = max(0, min(100, amount))
    }
    if let frame = dictionary["crop"] as? [String: Any],
      let x = Self.number(frame["x"]), let y = Self.number(frame["y"]),
      let width = Self.number(frame["width"]), let height = Self.number(frame["height"]),
      width > 0, height > 0
    {
      crop = CGRect(x: x, y: y, width: width, height: height)
    }
    straighten = max(-45, min(45, Self.number(dictionary["straighten"]) ?? 0))
    turns = ((Int(Self.number(dictionary["turns"]) ?? 0) % 4) + 4) % 4
    flip = (dictionary["flip"] as? Bool) ?? false
    over = (dictionary["over"] as? Bool) ?? false
  }

  init?(json: Data) {
    guard let dictionary = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else {
      return nil
    }
    self.init(dictionary)
  }

  var dictionary: [String: Any] {
    var result: [String: Any] = [
      "v": 1,
      "adjust": adjust,
      "filterAmount": filterAmount,
      "crop": Self.frame(crop),
      "straighten": straighten,
      "turns": turns,
      "flip": flip,
      "over": over,
    ]
    if let filter {
      result["filter"] = filter
    }
    return result
  }

  static func frame(_ crop: CGRect) -> [String: Double] {
    ["x": Double(crop.origin.x), "y": Double(crop.origin.y), "width": Double(crop.width), "height": Double(crop.height)]
  }

  private static func number(_ value: Any?) -> Double? {
    (value as? NSNumber)?.doubleValue
  }

  /// An adjustment as a fraction of its range, -1 to 1.
  func amount(_ name: String) -> CGFloat {
    CGFloat((adjust[name] ?? 0) / 100)
  }

  var angle: CGFloat {
    CGFloat(straighten) * .pi / 180
  }

  /// The turned photo's size, given the photo's own.
  func turned(_ size: CGSize) -> CGSize {
    turns % 2 == 1 ? CGSize(width: size.height, height: size.width) : size
  }
}

/// A crop in the turned photo's own pixels: a rectangle about `center`, turned by the edit's angle
/// against the photo. It is inside the photo when the box around the turned rectangle is.
struct CropGeometry: Equatable {
  var center: CGPoint
  var size: CGSize

  init(center: CGPoint, size: CGSize) {
    self.center = center
    self.size = size
  }

  init(_ frame: CGRect, in bounds: CGSize) {
    center = CGPoint(x: frame.origin.x * bounds.width, y: frame.origin.y * bounds.height)
    size = CGSize(width: frame.width * bounds.width, height: frame.height * bounds.height)
  }

  func frame(in bounds: CGSize) -> CGRect {
    CGRect(x: center.x / bounds.width, y: center.y / bounds.height, width: size.width / bounds.width, height: size.height / bounds.height)
  }

  /// Half the width and height of the upright box around the turned rectangle.
  private func halfBox(_ angle: CGFloat) -> CGSize {
    let c = abs(cos(angle))
    let s = abs(sin(angle))
    return CGSize(width: (size.width * c + size.height * s) / 2, height: (size.width * s + size.height * c) / 2)
  }

  func fits(in bounds: CGSize, angle: CGFloat) -> Bool {
    let half = halfBox(angle)
    let slack: CGFloat = 0.01
    return center.x - half.width >= -slack && center.x + half.width <= bounds.width + slack
      && center.y - half.height >= -slack && center.y + half.height <= bounds.height + slack
  }

  /// How many times larger the crop could be, about its centre, and still be inside the photo;
  /// under 1 when it has to shrink to be.
  func room(in bounds: CGSize, angle: CGFloat) -> CGFloat {
    let half = halfBox(angle)
    guard half.width > 0, half.height > 0 else {
      return 1
    }
    let across = min(center.x, bounds.width - center.x) / half.width
    let down = min(center.y, bounds.height - center.y) / half.height
    return max(0, min(across, down))
  }

  mutating func scale(by factor: CGFloat) {
    size = CGSize(width: size.width * factor, height: size.height * factor)
  }

  /// Shrinks the crop about its centre until it is inside the photo.
  mutating func shrinkToFit(in bounds: CGSize, angle: CGFloat) {
    let room = room(in: bounds, angle: angle)
    if room < 1 {
      scale(by: room)
    }
  }

  /// Moves the crop back inside the photo, as it is; one too large to be is shrunk first.
  mutating func moveInside(_ bounds: CGSize, angle: CGFloat) {
    var half = halfBox(angle)
    let over = max(half.width * 2 / bounds.width, half.height * 2 / bounds.height)
    if over > 1 {
      scale(by: 1 / over)
      half = halfBox(angle)
    }
    center.x = min(max(center.x, half.width), bounds.width - half.width)
    center.y = min(max(center.y, half.height), bounds.height - half.height)
  }

  /// The largest rectangle of a shape (width over height) inside this one, about the same centre.
  mutating func conform(to aspect: CGFloat) {
    guard aspect > 0, size.height > 0 else {
      return
    }
    if size.width / size.height > aspect {
      size.width = size.height * aspect
    } else {
      size.height = size.width / aspect
    }
  }

  /// The same part of the picture after the photo is flipped and turned another way: through the
  /// photo's own coordinates, so it holds however the two changed.
  func moved(from old: PhotoEdit, to new: PhotoEdit, photo: CGSize) -> CropGeometry {
    var point = center
    var bounds = old.turned(photo)
    for _ in 0..<old.turns {
      point = CGPoint(x: point.y, y: bounds.width - point.x)
      bounds = CGSize(width: bounds.height, height: bounds.width)
    }
    if old.flip {
      point.x = bounds.width - point.x
    }
    if new.flip {
      point.x = bounds.width - point.x
    }
    for _ in 0..<new.turns {
      point = CGPoint(x: bounds.height - point.y, y: point.x)
      bounds = CGSize(width: bounds.height, height: bounds.width)
    }
    let swaps = (new.turns - old.turns) % 2 != 0
    return CropGeometry(center: point, size: swaps ? CGSize(width: size.height, height: size.width) : size)
  }
}

func turn(_ point: CGPoint, by angle: CGFloat) -> CGPoint {
  CGPoint(x: point.x * cos(angle) - point.y * sin(angle), y: point.x * sin(angle) + point.y * cos(angle))
}

struct EditFailure: LocalizedError {
  let errorDescription: String?

  init(_ message: String) {
    errorDescription = message
  }
}
