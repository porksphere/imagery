import Dispatch
import Foundation

/// What an edit draws, pixel by pixel: `packages/edit` again, line for line, so the same edit of
/// the same pixels is the same picture here as on the server and in a browser. Nothing in it is
/// Apple's: it is run against `packages/edit/vectors.json` (the `vectors` folder beside this one),
/// and a change to either side that moves a byte fails there. Every number is a `Double` worked in
/// the order the TypeScript works it, and nothing is left to a library that rounds its own way.
enum EditMath {
  // MARK: The functions a processor doesn't work out itself (maths.ts)

  private static let ln2 = 0.6931471805599453
  private static let halfPi = 1.5707963267948966

  static func round(_ x: Double) -> Double {
    (x + 0.5).rounded(.down)
  }

  static func ln(_ x: Double) -> Double {
    if !(x > 0) || x == .infinity {
      return .nan
    }
    var m = x
    var e = 0.0
    while m >= 1.4142135623730951 {
      m /= 2
      e += 1
    }
    while m < 0.7071067811865476 {
      m *= 2
      e -= 1
    }
    let s = (m - 1) / (m + 1)
    let s2 = s * s
    var sum = 0.0
    for k in stride(from: 27, through: 1, by: -2) {
      sum = sum * s2 + 1 / Double(k)
    }
    return e * ln2 + 2 * s * sum
  }

  static func exp(_ x: Double) -> Double {
    if !(x > -700 && x < 700) {
      return x >= 700 ? .infinity : x <= -700 ? 0 : .nan
    }
    let k = (x / ln2 + 0.5).rounded(.down)
    let r = x - k * ln2
    var sum = 1.0
    for i in stride(from: 16, through: 1, by: -1) {
      sum = 1 + (sum * r) / Double(i)
    }
    var doublings = Int(k)
    while doublings > 0 {
      sum *= 2
      doublings -= 1
    }
    while doublings < 0 {
      sum /= 2
      doublings += 1
    }
    return sum
  }

  static func pow(_ base: Double, _ power: Double) -> Double {
    base > 0 ? exp(power * ln(base)) : 0
  }

  static func sinCos(_ angle: Double) -> (sin: Double, cos: Double) {
    let k = (angle / halfPi + 0.5).rounded(.down)
    let r = angle - k * halfPi
    let r2 = r * r
    var s = 1.0
    for i in stride(from: 19, through: 3, by: -2) {
      s = 1 - (s * r2) / Double(i * (i - 1))
    }
    s *= r
    var c = 1.0
    for i in stride(from: 18, through: 2, by: -2) {
      c = 1 - (c * r2) / Double(i * (i - 1))
    }
    let quarter = Int(k - 4 * (k / 4).rounded(.down))
    switch quarter {
    case 0: return (s, c)
    case 1: return (c, -s)
    case 2: return (-s, -c)
    default: return (-c, s)
    }
  }

  static func sin(_ angle: Double) -> Double {
    sinCos(angle).sin
  }

  static func cos(_ angle: Double) -> Double {
    sinCos(angle).cos
  }

  private static func clamp(_ value: Double, _ least: Double, _ most: Double) -> Double {
    min(most, max(least, value))
  }

  // MARK: The edit and the picture

  struct Edit {
    var adjust: [String: Double] = [:]
    /// The crop's centre and size as fractions of the turned photo.
    var cropX = 0.5
    var cropY = 0.5
    var cropWidth = 1.0
    var cropHeight = 1.0
    var straighten = 0.0
    var turns = 0
    var flip = false

    func amount(_ name: String) -> Double {
      (adjust[name] ?? 0) / 100
    }
  }

  /// A picture's pixels, `channels` bytes to each (red, green, blue, and one more left alone), a
  /// row after another. Its memory is its own, and may be larger than the picture has come to be.
  final class Picture: @unchecked Sendable {
    let pixels: UnsafeMutablePointer<UInt8>
    private(set) var width: Int
    private(set) var height: Int
    let channels: Int

    var count: Int {
      width * height * channels
    }

    init(width: Int, height: Int, channels: Int) {
      self.width = width
      self.height = height
      self.channels = channels
      pixels = UnsafeMutablePointer<UInt8>.allocate(capacity: max(1, width * height * channels))
    }

    deinit {
      pixels.deallocate()
    }

    func copy() -> Picture {
      let other = Picture(width: width, height: height, channels: channels)
      other.pixels.update(from: pixels, count: count)
      return other
    }

    /// Cuts an upright crop out in place: rows only move towards the start (frame.ts, cutUpright).
    fileprivate func cut(left: Int, top: Int, width w: Int, height h: Int) {
      let span = w * channels
      for y in 0..<h {
        let from = ((top + y) * width + left) * channels
        memmove(pixels + y * span, pixels + from, span)
      }
      width = w
      height = h
    }
  }

  /// Runs `body` over 0..<count in pieces of `size`, on as many threads as the machine has. Each
  /// piece writes its own rows, so the picture is the same however many there are.
  private static func pieces(_ count: Int, of size: Int, _ body: (Range<Int>) -> Void) {
    let n = (count + size - 1) / size
    if n <= 1 {
      if count > 0 {
        body(0..<count)
      }
      return
    }
    DispatchQueue.concurrentPerform(iterations: n) { i in
      body(i * size..<min(count, (i + 1) * size))
    }
  }

  // MARK: Colour (color.ts)

  private static let top = 2.0
  private static let litSize = 1024
  private static let toneSize = 4096
  private static let edgeSize = 1024

  private static func decode(_ v: Double) -> Double {
    v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
  }

  private static func encode(_ l: Double) -> Double {
    l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1 / 2.4) - 0.055
  }

  private static func lightAt(_ i: Int, _ size: Int) -> Double {
    let root = (Double(i) / Double(size - 1)) * top
    return root * root
  }

  struct ColorPlan {
    var light: [Float]
    var lit: [Float]?
    var red: Double
    var green: Double
    var blue: Double
    var tone: [Float]
    var saturation: Double
    var vibrance: Double
    var vignette: Double
  }

  private static func curveThrough(_ ys: [Double]) -> (Double) -> Double {
    let n = ys.count
    let h = 1 / Double(n - 1)
    var d: [Double] = []
    for i in 0..<(n - 1) {
      d.append((ys[i + 1] - ys[i]) / h)
    }
    var m: [Double] = [d[0]]
    for i in 1..<(n - 1) {
      m.append(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2)
    }
    m.append(d[n - 2])
    for i in 0..<(n - 1) {
      if d[i] == 0 {
        m[i] = 0
        m[i + 1] = 0
        continue
      }
      let a = m[i] / d[i]
      let b = m[i + 1] / d[i]
      let s = a * a + b * b
      if s > 9 {
        let t = 3 / s.squareRoot()
        m[i] = t * a * d[i]
        m[i + 1] = t * b * d[i]
      }
    }
    return { v in
      if v <= 0 {
        return ys[0] + v * m[0]
      }
      if v >= 1 {
        return ys[n - 1] + (v - 1) * m[n - 1]
      }
      let i = min(n - 2, Int((v / h).rounded(.down)))
      let t = (v - Double(i) * h) / h
      let t2 = t * t
      let t3 = t2 * t
      let a: Double = (2 * t3 - 3 * t2 + 1) * ys[i]
      let b: Double = (t3 - 2 * t2 + t) * h * m[i]
      let c: Double = (-2 * t3 + 3 * t2) * ys[i + 1]
      let d: Double = (t3 - t2) * h * m[i + 1]
      return a + b + c + d
    }
  }

  static func colors(_ edit: Edit) -> Bool {
    ["exposure", "brilliance", "highlights", "shadows", "contrast", "brightness", "blackPoint", "saturation", "vibrance", "warmth", "tint", "vignette"]
      .contains { (edit.adjust[$0] ?? 0) != 0 }
  }

  static func colorPlan(_ edit: Edit) -> ColorPlan {
    let exposure = pow(2, edit.amount("exposure") * 1.5)
    var light = [Float](repeating: 0, count: 256)
    for i in 0..<256 {
      light[i] = Float(decode(Double(i) / 255) * exposure)
    }

    let brilliance = edit.amount("brilliance")
    let highlights = edit.amount("highlights")
    let shadows = clamp(edit.amount("shadows") * 0.8 + brilliance * 0.5, -1, 1)
    let held = clamp(-min(highlights, 0) * 0.7 + max(brilliance, 0) * 0.3, 0, 0.7)
    var lit: [Float]?
    if shadows != 0 || held != 0 {
      var table = [Float](repeating: 0, count: litSize)
      let lift = shadows * (shadows > 0 ? 0.7 : 0.6)
      for i in 0..<litSize {
        let y = lightAt(i, litSize)
        if y <= 0 || y >= 1 {
          table[i] = 1
          continue
        }
        var p = encode(y)
        let q = 1 - p
        p *= 1 + lift * (q * q * q)
        p -= held * 1.55 * p * p * p * (1 - p)
        table[i] = Float(decode(p) / y)
      }
      lit = table
    }

    let warmth = edit.amount("warmth")
    let tint = edit.amount("tint")
    var red = (1 + 0.22 * warmth) * (1 + 0.08 * tint)
    var green = (1 + 0.02 * warmth) * (1 - 0.16 * tint)
    var blue = (1 - 0.26 * warmth) * (1 + 0.08 * tint)
    let grey = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    red /= grey
    green /= grey
    blue /= grey

    let brightness = edit.amount("brightness")
    let raised = max(highlights, 0)
    let curve = curveThrough([0, 0.25 + 0.09 * brightness, 0.5 + 0.13 * brightness + 0.03 * raised, 0.75 + 0.09 * brightness + 0.11 * raised, 1])
    let blackPoint = edit.amount("blackPoint")
    let edge = abs(blackPoint) * 0.14
    let gain = blackPoint > 0 ? 1 / (1 - edge) : 1 - edge
    let bias = blackPoint > 0 ? -edge / (1 - edge) : edge
    let contrast = 1 + 0.35 * edit.amount("contrast") + 0.06 * brilliance
    var tone = [Float](repeating: 0, count: toneSize)
    for i in 0..<toneSize {
      let v = curve(encode(lightAt(i, toneSize))) * gain + bias
      tone[i] = Float(((v - 0.5) * contrast + 0.5) * 255)
    }

    return ColorPlan(
      light: light,
      lit: lit,
      red: red,
      green: green,
      blue: blue,
      tone: tone,
      saturation: 1 + edit.amount("saturation"),
      vibrance: edit.amount("vibrance"),
      vignette: edit.amount("vignette")
    )
  }

  private static func towardsEdge(_ length: Int) -> [Float] {
    var out = [Float](repeating: 0, count: length)
    for i in 0..<length {
      let d = (Double(i) + 0.5 - Double(length) / 2) / (Double(length) / 2)
      out[i] = Float((d * d) / 2)
    }
    return out
  }

  private static func vignetteBy() -> [Float] {
    var out = [Float](repeating: 0, count: edgeSize)
    for i in 0..<edgeSize {
      let t = clamp(((Double(i) / Double(edgeSize - 1)).squareRoot() - 0.35) / 0.65, 0, 1)
      out[i] = Float(t * t * (3 - 2 * t))
    }
    return out
  }

  /// Colours a picture in place. The vignette follows the frame, so the picture is the photo as it is cropped.
  static func color(_ picture: Picture, _ plan: ColorPlan) {
    let width = picture.width
    let height = picture.height
    let channels = picture.channels
    let pixels = picture.pixels
    let red = plan.red
    let green = plan.green
    let blue = plan.blue
    let perLit = Double(litSize - 1) / top
    let perTone = Double(toneSize - 1) / top
    let lastTone = toneSize - 1
    let lastLit = litSize - 1
    let saturation = plan.saturation
    let vibrance = plan.vibrance
    let vignette = plan.vignette
    let chroma = saturation != 1 || vibrance != 0
    let framed = vignette != 0
    let acrossTable = framed ? towardsEdge(width) : []
    let downTable = framed ? towardsEdge(height) : []
    let fallTable = framed ? vignetteBy() : []
    let darken = vignette > 0 ? 0.6 * vignette : 0
    let lighten = vignette < 0 ? -0.5 * vignette : 0
    let litTable = plan.lit ?? []
    let hasLit = plan.lit != nil

    plan.light.withUnsafeBufferPointer { light in
      litTable.withUnsafeBufferPointer { lit in
        plan.tone.withUnsafeBufferPointer { tone in
          acrossTable.withUnsafeBufferPointer { across in
            downTable.withUnsafeBufferPointer { down in
              fallTable.withUnsafeBufferPointer { fall in
                pieces(height, of: 64) { rows in
                  for y in rows {
                    let out = framed ? Double(down[y]) : 0
                    var at = y * width * channels
                    for x in 0..<width {
                      var r = Double(light[Int(pixels[at])])
                      var g = Double(light[Int(pixels[at + 1])])
                      var b = Double(light[Int(pixels[at + 2])])
                      if hasLit {
                        let i = Int((0.2126 * r + 0.7152 * g + 0.0722 * b).squareRoot() * perLit + 0.5)
                        let by = Double(lit[i > lastLit ? lastLit : i])
                        r *= by
                        g *= by
                        b *= by
                      }
                      var i = Int((r * red).squareRoot() * perTone + 0.5)
                      r = Double(tone[i > lastTone ? lastTone : i])
                      i = Int((g * green).squareRoot() * perTone + 0.5)
                      g = Double(tone[i > lastTone ? lastTone : i])
                      i = Int((b * blue).squareRoot() * perTone + 0.5)
                      b = Double(tone[i > lastTone ? lastTone : i])
                      if chroma {
                        let grey = 0.2126 * r + 0.7152 * g + 0.0722 * b
                        var most = r > g ? r : g
                        if b > most {
                          most = b
                        }
                        var least = r < g ? r : g
                        if b < least {
                          least = b
                        }
                        let k = saturation * (1 + vibrance * (most > 0 ? 1 - (most - least) / most : 0))
                        r = grey + (r - grey) * k
                        g = grey + (g - grey) * k
                        b = grey + (b - grey) * k
                      }
                      if framed {
                        let t = Double(fall[Int((Double(across[x]) + out) * Double(edgeSize - 1) + 0.5)])
                        if darken > 0 {
                          let by = 1 - darken * t
                          r *= by
                          g *= by
                          b *= by
                        } else {
                          let by = lighten * t
                          r += (255 - r) * by
                          g += (255 - g) * by
                          b += (255 - b) * by
                        }
                      }
                      pixels[at] = r <= 0 ? 0 : r >= 255 ? 255 : UInt8(r + 0.5)
                      pixels[at + 1] = g <= 0 ? 0 : g >= 255 ? 255 : UInt8(g + 0.5)
                      pixels[at + 2] = b <= 0 ? 0 : b >= 255 ? 255 : UInt8(b + 0.5)
                      at += channels
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // MARK: Detail (detail.ts)

  private typealias Plane = UnsafeMutablePointer<UInt8>

  private static func boxAcross(_ from: Plane, _ to: Plane, _ width: Int, _ height: Int, _ r: Int) {
    let each = 1 / Double(2 * r + 1)
    let last = width - 1
    pieces(height, of: 64) { rows in
      for y in rows {
        let row = y * width
        var sum = Int(from[row]) * (r + 1)
        for i in 1...r {
          sum += Int(from[row + (i < last ? i : last)])
        }
        for x in 0..<width {
          to[row + x] = UInt8(Double(sum) * each + 0.5)
          let next = x + r + 1
          let prev = x - r
          sum += Int(from[row + (next < last ? next : last)]) - Int(from[row + (prev > 0 ? prev : 0)])
        }
      }
    }
  }

  private static func boxDown(_ from: Plane, _ to: Plane, _ width: Int, _ height: Int, _ r: Int) {
    let each = 1 / Double(2 * r + 1)
    let last = height - 1
    pieces(width, of: 256) { columns in
      var sums = [Int](repeating: 0, count: columns.count)
      let first = columns.lowerBound
      for x in columns {
        sums[x - first] = Int(from[x]) * (r + 1)
      }
      for i in 1...r {
        let row = (i < last ? i : last) * width
        for x in columns {
          sums[x - first] += Int(from[row + x])
        }
      }
      for y in 0..<height {
        let row = y * width
        let next = (y + r + 1 < last ? y + r + 1 : last) * width
        let prev = (y - r > 0 ? y - r : 0) * width
        for x in columns {
          let sum = sums[x - first]
          to[row + x] = UInt8(Double(sum) * each + 0.5)
          sums[x - first] = sum + Int(from[next + x]) - Int(from[prev + x])
        }
      }
    }
  }

  private static func near(_ from: Plane, _ to: Plane, _ width: Int, _ height: Int, _ share: Double, _ step: Int) {
    let own = 1 - 2 * share
    let count = width * height
    let rows = step == 1
    pieces(height, of: 64) { range in
      for y in range {
        let row = y * width
        for x in 0..<width {
          let at = row + x
          var before = at - step
          var after = at + step
          if rows ? x == 0 : before < 0 {
            before = at
          }
          if rows ? x == width - 1 : after >= count {
            after = at
          }
          let beside = Double(Int(from[before]) + Int(from[after]))
          to[at] = UInt8(Double(from[at]) * own + beside * share + 0.5)
        }
      }
    }
  }

  private static func boxes(_ sigma: Double) -> [Double] {
    let ideal = ((12 * sigma * sigma) / 3 + 1).squareRoot()
    var lower = ideal.rounded(.down)
    if lower.truncatingRemainder(dividingBy: 2) == 0 {
      lower -= 1
    }
    let m = round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4))
    return [0.0, 1.0, 2.0].map { $0 < m ? lower : lower + 2 }
  }

  private static func blur(_ plane: Plane, _ out: Plane, _ spare: Plane, _ width: Int, _ height: Int, _ sigma: Double) {
    if sigma < 0.9 {
      let share = min(0.25, (sigma * sigma) / 2)
      near(plane, spare, width, height, share, 1)
      near(spare, out, width, height, share, width)
      return
    }
    var from = plane
    for size in boxes(sigma) {
      let r = (Int(size) - 1) >> 1
      if r < 1 {
        continue
      }
      boxAcross(from, spare, width, height, r)
      boxDown(spare, out, width, height, r)
      from = out
    }
    if from == plane {
      out.update(from: plane, count: width * height)
    }
  }

  private enum Step {
    case noise(grain: Double)
    case definition(Double)
    case sharpness(Double)
  }

  /// Smooths and sharpens a picture in place, by how light each pixel is.
  static func refine(_ picture: Picture, _ edit: Edit, perPixel: Double, longSide: Double) {
    let noiseReduction = max(0, edit.amount("noiseReduction"))
    let definition = max(0, edit.amount("definition"))
    let sharpness = max(0, edit.amount("sharpness"))
    guard noiseReduction > 0 || definition > 0 || sharpness > 0 else {
      return
    }
    let width = picture.width
    let height = picture.height
    let channels = picture.channels
    let pixels = picture.pixels
    let count = width * height
    let light = Plane.allocate(capacity: max(1, count))
    let soft = Plane.allocate(capacity: max(1, count))
    let spare = Plane.allocate(capacity: max(1, count))
    defer {
      light.deallocate()
      soft.deallocate()
      spare.deallocate()
    }
    let scale = (longSide / 3000) * perPixel

    var steps: [(sigma: Double, step: Step)] = []
    if noiseReduction > 0 {
      steps.append((max(0.7, 1.5 * perPixel), .noise(grain: noiseReduction * 10)))
    }
    if definition > 0 {
      steps.append((max(2, 40 * scale), .definition(definition)))
    }
    if sharpness > 0 {
      steps.append((max(0.6, scale), .sharpness(sharpness)))
    }

    for (sigma, step) in steps {
      pieces(height, of: 64) { rows in
        for y in rows {
          var at = y * width * channels
          for i in (y * width)..<((y + 1) * width) {
            let red = Int(pixels[at]) * 77
            let green = Int(pixels[at + 1]) * 150
            let blue = Int(pixels[at + 2]) * 29
            light[i] = UInt8((red + green + blue + 128) >> 8)
            at += channels
          }
        }
      }
      blur(light, soft, spare, width, height, sigma)
      pieces(height, of: 64) { rows in
        for y in rows {
          var at = y * width * channels
          for i in (y * width)..<((y + 1) * width) {
            let l = Double(light[i])
            let s = Double(soft[i])
            let made: Double
            switch step {
            case .noise(let grain):
              let d = l - s
              let far = d < 0 ? -d : d
              made = far >= grain ? l : s + (d * far * far) / (grain * grain)
            case .definition(let amount):
              made = l + (l - s) * 0.45 * amount
            case .sharpness(let amount):
              made = l + (l - s) * 1.4 * amount
            }
            let d = made - l
            if d != 0 {
              let r = Double(pixels[at]) + d
              let g = Double(pixels[at + 1]) + d
              let b = Double(pixels[at + 2]) + d
              pixels[at] = r <= 0 ? 0 : r >= 255 ? 255 : UInt8(r + 0.5)
              pixels[at + 1] = g <= 0 ? 0 : g >= 255 ? 255 : UInt8(g + 0.5)
              pixels[at + 2] = b <= 0 ? 0 : b >= 255 ? 255 : UInt8(b + 0.5)
            }
            at += channels
          }
        }
      }
    }
  }

  /// An edit's adjustments on a picture, in place (draw.ts).
  static func draw(_ picture: Picture, _ edit: Edit, perPixel: Double, longSide: Double) {
    if colors(edit) {
      color(picture, colorPlan(edit))
    }
    refine(picture, edit, perPixel: perPixel, longSide: longSide)
  }

  // MARK: The frame (geometry.ts, frame.ts, render.ts)

  struct Crop {
    var x: Double
    var y: Double
    var width: Double
    var height: Double
  }

  static func radians(_ degrees: Double) -> Double {
    (degrees * Double.pi) / 180
  }

  private static func halfBox(_ crop: Crop, _ angle: Double) -> (width: Double, height: Double) {
    let c = abs(cos(angle))
    let s = abs(sin(angle))
    return ((crop.width * c + crop.height * s) / 2, (crop.width * s + crop.height * c) / 2)
  }

  /// The crop moved back inside the photo, as it is; one too large to be is shrunk first.
  static func movedInside(_ crop: Crop, width: Double, height: Double, angle: Double) -> Crop {
    var sized = crop
    let first = halfBox(crop, angle)
    let most = first.width > 0 && first.height > 0 ? min(width / (first.width * 2), height / (first.height * 2)) : 1
    if most < 1 {
      sized.width = crop.width * most
      sized.height = crop.height * most
    }
    let half = halfBox(sized, angle)
    sized.x = min(max(sized.x, half.width), width - half.width)
    sized.y = min(max(sized.y, half.height), height - half.height)
    return sized
  }

  /// The photo flipped left to right, then turned in quarter turns clockwise.
  static func turned(_ photo: Picture, turns: Int, flip: Bool) -> Picture {
    if turns == 0 && !flip {
      return photo
    }
    let width = photo.width
    let height = photo.height
    let channels = photo.channels
    let lies = turns % 2 == 1
    let w = lies ? height : width
    let h = lies ? width : height
    let out = Picture(width: w, height: h, channels: channels)
    let from = photo.pixels
    let to = out.pixels
    pieces(h, of: 64) { rows in
      for y in rows {
        var at = y * w * channels
        for x in 0..<w {
          var sx = turns == 0 ? x : turns == 1 ? y : turns == 2 ? width - 1 - x : width - 1 - y
          let sy = turns == 0 ? y : turns == 1 ? height - 1 - x : turns == 2 ? height - 1 - y : x
          if flip {
            sx = width - 1 - sx
          }
          let source = (sy * width + sx) * channels
          for c in 0..<channels {
            to[at + c] = from[source + c]
          }
          at += channels
        }
      }
    }
    return out
  }

  private static func weights(_ t: Double, _ into: UnsafeMutablePointer<Double>) {
    into[0] = (((-t + 2) * t - 1) * t) / 2
    into[1] = ((3 * t - 5) * t * t + 2) / 2
    into[2] = (((-3 * t + 4) * t + 1) * t) / 2
    into[3] = ((t - 1) * t * t) / 2
  }

  /// Cuts a crop turned against the photo out of it, upright: every pixel from the sixteen around where it falls.
  private static func cutTurned(_ photo: Picture, _ crop: Crop, _ angle: Double, _ outWidth: Int, _ outHeight: Int) -> Picture {
    let width = photo.width
    let height = photo.height
    let channels = photo.channels
    let out = Picture(width: outWidth, height: outHeight, channels: channels)
    let source = photo.pixels
    let made = out.pixels
    let cosine = cos(angle)
    let sine = sin(angle)
    let lastX = width - 1
    let lastY = height - 1
    pieces(outHeight, of: 32) { range in
      var wx = [Double](repeating: 0, count: 4)
      var wy = [Double](repeating: 0, count: 4)
      var cols = [Int](repeating: 0, count: 4)
      var rows = [Int](repeating: 0, count: 4)
      for j in range {
        let v = Double(j) + 0.5 - Double(outHeight) / 2
        var at = j * outWidth * channels
        for i in 0..<outWidth {
          let u = Double(i) + 0.5 - Double(outWidth) / 2
          let sx = crop.x + u * cosine - v * sine - 0.5
          let sy = crop.y + u * sine + v * cosine - 0.5
          let x0 = sx.rounded(.down)
          let y0 = sy.rounded(.down)
          wx.withUnsafeMutableBufferPointer { weights(sx - x0, $0.baseAddress!) }
          wy.withUnsafeMutableBufferPointer { weights(sy - y0, $0.baseAddress!) }
          for k in 0..<4 {
            let x = Int(x0) - 1 + k
            let y = Int(y0) - 1 + k
            cols[k] = (x < 0 ? 0 : x > lastX ? lastX : x) * channels
            rows[k] = (y < 0 ? 0 : y > lastY ? lastY : y) * width * channels
          }
          for c in 0..<3 {
            var sum = 0.0
            for k in 0..<4 {
              let row = rows[k] + c
              let p0 = Double(source[row + cols[0]])
              let p1 = Double(source[row + cols[1]])
              let p2 = Double(source[row + cols[2]])
              let p3 = Double(source[row + cols[3]])
              let across: Double = wx[0] * p0 + wx[1] * p1 + wx[2] * p2 + wx[3] * p3
              sum += wy[k] * across
            }
            made[at + c] = sum <= 0 ? 0 : sum >= 255 ? 255 : UInt8(sum + 0.5)
          }
          if channels == 4 {
            made[at + 3] = 255
          }
          at += channels
        }
      }
    }
    return out
  }

  /// The photo as an edit leaves it (render.ts): `photo` is the photo the way up it is seen, its
  /// colours sRGB's or its own Display P3's, and is worked over. A smaller copy is drawn as the
  /// photo will look at that size: `perPixel` is how many of its pixels one of the photo's is
  /// drawn on, and `longSide` the photo's own longer side.
  static func rendered(_ photo: Picture, _ edit: Edit, perPixel: Double = 1, longSide: Double? = nil) -> Picture {
    let longSide = longSide ?? Double(max(photo.width, photo.height))
    let whole = turned(photo, turns: edit.turns, flip: edit.flip)
    let width = Double(whole.width)
    let height = Double(whole.height)
    let angle = radians(edit.straighten)
    let crop = movedInside(
      Crop(x: edit.cropX * width, y: edit.cropY * height, width: edit.cropWidth * width, height: edit.cropHeight * height),
      width: width,
      height: height,
      angle: angle
    )
    let picture: Picture
    if angle == 0 {
      let w = min(width, max(1, round(crop.width)))
      let h = min(height, max(1, round(crop.height)))
      let left = min(width - w, max(0, round(crop.x - w / 2)))
      let top = min(height - h, max(0, round(crop.y - h / 2)))
      whole.cut(left: Int(left), top: Int(top), width: Int(w), height: Int(h))
      picture = whole
    } else {
      picture = cutTurned(whole, crop, angle, Int(max(1, round(crop.width))), Int(max(1, round(crop.height))))
    }
    draw(picture, edit, perPixel: perPixel, longSide: longSide)
    return picture
  }

  // MARK: Which colours an edit is worked in (profile.ts)

  enum Space: String {
    case srgb
    case displayP3 = "display-p3"
  }

  private static let p3Colours = [[33759, 15807, -69], [19135, 45367, 2745], [10296, 4363, 51385]]
  private static let srgbColours = [[28578, 14581, 912], [25241, 46981, 6362], [9376, 3972, 46799]]
  private static let near = 655
  private static let srgbCurve = [157_286, 62119, 3417, 5072, 2651]
  private static let srgbTable = [3334, 14027, 34243]
  private static let close = 131
  private static let formula = [1, 3, 4, 5, 7]

  /// What a profile says of its colours: its red, green and blue, and whether all three are on
  /// sRGB's curve.
  private struct Said {
    var colours: [[Int]]
    var curved: Bool
  }

  /// Reads a profile that gives its colours the plain way, as three colours and a curve for each.
  /// Nothing for one that doesn't, or that is cut short or broken.
  private static func said(_ profile: [UInt8]) -> Said? {
    let count = profile.count
    func number(_ i: Int) -> Int {
      Int(profile[i]) << 24 | Int(profile[i + 1]) << 16 | Int(profile[i + 2]) << 8 | Int(profile[i + 3])
    }
    func signed(_ i: Int) -> Int {
      profile[i] >= 128 ? number(i) - 4_294_967_296 : number(i)
    }
    func says(_ i: Int, _ text: String) -> Bool {
      i + 4 <= count && text.utf8.elementsEqual(profile[i..<(i + 4)])
    }
    func near(_ i: Int, _ wanted: Int) -> Bool {
      abs(signed(i) - wanted) <= close
    }
    /// Whether a curve is sRGB's; nothing for one that can't be read.
    func curve(_ from: Int) -> Bool? {
      guard from + 12 <= count else {
        return nil
      }
      if says(from, "para") {
        let kind = Int(profile[from + 8]) * 256 + Int(profile[from + 9])
        guard kind <= 4, from + 12 + formula[kind] * 4 <= count else {
          return nil
        }
        guard kind >= 3 else {
          return false
        }
        return (0..<5).allSatisfy { near(from + 12 + $0 * 4, srgbCurve[$0]) }
          && (kind == 3 || (near(from + 32, 0) && near(from + 36, 0)))
      }
      guard says(from, "curv") else {
        return nil
      }
      let steps = number(from + 8) - 1
      guard from + 14 + steps * 2 <= count else {
        return nil
      }
      guard steps >= 1 else {
        return false
      }
      func entry(_ n: Int) -> Int {
        Int(profile[from + 12 + n * 2]) * 256 + Int(profile[from + 13 + n * 2])
      }
      return (0..<3).allSatisfy { n in
        let quarters = (n + 1) * steps
        let at = quarters / 4
        let past = quarters % 4
        return abs(entry(at) * (4 - past) + (past > 0 ? entry(at + 1) * past : 0) - srgbTable[n] * 4) <= close * 4
      }
    }

    guard count >= 132, says(36, "acsp"), says(16, "RGB ") else {
      return nil
    }
    let names = ["rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC"]
    var colours = [[Int]](repeating: [], count: 3)
    var curved = true
    var found = 0
    for t in 0..<number(128) {
      let entry = 132 + t * 12
      guard entry + 12 <= count else {
        return nil
      }
      guard let which = names.firstIndex(where: { says(entry, $0) }) else {
        continue
      }
      let from = number(entry + 4)
      if which < 3 {
        guard from + 20 <= count, says(from, "XYZ ") else {
          return nil
        }
        colours[which] = [signed(from + 8), signed(from + 12), signed(from + 16)]
      } else {
        guard let srgbs = curve(from) else {
          return nil
        }
        curved = curved && srgbs
      }
      found |= 1 << which
    }
    return found == 63 ? Said(colours: colours, curved: curved) : nil
  }

  private static func alike(_ colours: [[Int]], _ wanted: [[Int]]) -> Bool {
    (0..<3).allSatisfy { i in (0..<3).allSatisfy { abs(colours[i][$0] - wanted[i][$0]) <= near } }
  }

  /// Whether an ICC colour profile is Display P3's, by its three colours and its curve: a photo in
  /// it is edited on its own numbers.
  static func isDisplayP3(_ profile: [UInt8]) -> Bool {
    guard let said = said(profile) else {
      return false
    }
    return said.curved && alike(said.colours, p3Colours)
  }

  /// The colours a photo with this profile has its edit worked in: Display P3 for one whose red,
  /// green and blue are not sRGB's, which is brought into it unless it is in it already.
  static func space(of profile: [UInt8]?) -> Space {
    guard let profile, let said = said(profile), !alike(said.colours, srgbColours) else {
      return .srgb
    }
    return .displayP3
  }
}
