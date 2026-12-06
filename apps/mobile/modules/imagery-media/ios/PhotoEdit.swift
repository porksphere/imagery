import CoreGraphics
import Foundation

/// An edit of a photo as the editor's screen holds it, and as it is kept with the photo in the
/// photo library (JSON, in the adjustment data) so the editor can take it up again. The names and
/// what each means are fixed once a photo has been saved with them: a new adjustment is a new name.
/// What they mean is what `EditMath` draws, the same as the server and a browser draw.
struct PhotoEdit: Equatable {
  static let formatIdentifier = "com.porksphere.imagery.edit"
  /// 1 was drawn with Core Image's own filters, which no other renderer has: such an edit is not
  /// taken up again, and the picture it made is edited over like another app's.
  static let formatVersion = "2"
  /// The adjustments that only go one way, from 0.
  private static let oneWay: Set<String> = ["auto", "sharpness", "definition", "noiseReduction"]

  /// Each adjustment by name, -100 to 100 (0 to 100 for those that only go one way); 0 where absent.
  var adjust: [String: Double] = [:]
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
  /// What Auto made of the photo when a saved edit was drawn: an edit taken up again is drawn with
  /// the same. Only a saved edit has them; the screen never does.
  var levels: EditMath.Levels?

  init() {}

  init(_ dictionary: [String: Any]) {
    if let values = dictionary["adjust"] as? [String: Any] {
      for (name, value) in values {
        if let number = Self.number(value) {
          let amount = max(Self.oneWay.contains(name) ? 0 : -100, min(100, number))
          if amount != 0 {
            adjust[name] = amount
          }
        }
      }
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
    if let kept = dictionary["levels"] as? [String: Any],
      let low = Self.number(kept["low"]), let high = Self.number(kept["high"]), let gamma = Self.number(kept["gamma"]),
      low >= 0, high <= 1, high > low, gamma > 0, gamma < 10
    {
      levels = EditMath.Levels(low: low, high: high, gamma: gamma)
    }
  }

  init?(json: Data) {
    guard let dictionary = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else {
      return nil
    }
    self.init(dictionary)
  }

  var dictionary: [String: Any] {
    var made: [String: Any] = [
      "v": 2,
      "adjust": adjust,
      "crop": Self.frame(crop),
      "straighten": straighten,
      "turns": turns,
      "flip": flip,
      "over": over,
    ]
    if let levels {
      made["levels"] = ["low": levels.low, "high": levels.high, "gamma": levels.gamma]
    }
    return made
  }

  /// The edit as `EditMath` draws it.
  var math: EditMath.Edit {
    var made = EditMath.Edit()
    made.adjust = adjust
    made.cropX = Double(crop.origin.x)
    made.cropY = Double(crop.origin.y)
    made.cropWidth = Double(crop.width)
    made.cropHeight = Double(crop.height)
    made.straighten = straighten
    made.turns = turns
    made.flip = flip
    return made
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

  /// How many times larger the crop could be and still be inside the photo, wherever in it there
  /// is the most room; under 1 when it is too large to be inside at all.
  func growth(in bounds: CGSize, angle: CGFloat) -> CGFloat {
    let half = halfBox(angle)
    guard half.width > 0, half.height > 0 else {
      return 1
    }
    return min(bounds.width / (half.width * 2), bounds.height / (half.height * 2))
  }

  /// Moves the crop back inside the photo, as it is; one too large to be is shrunk first.
  mutating func moveInside(_ bounds: CGSize, angle: CGFloat) {
    let growth = growth(in: bounds, angle: angle)
    if growth < 1 {
      scale(by: growth)
    }
    let half = halfBox(angle)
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
