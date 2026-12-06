import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation

/// What an edit does to a picture, at any size: the editor draws a small copy with it as its
/// controls move, and the photo is saved through the same steps. Colour first, on the photo as it
/// was taken; then the flip, the turns and the crop; the vignette last, since it follows the frame.
enum EditRenderer {
  static let context = CIContext(options: [.cacheIntermediates: false])
  /// Every picture is drawn on this one queue: a photo's auto filters are shared by all the views
  /// that draw it, and a Core Image filter is not to be used from two threads.
  static let queue = DispatchQueue(label: "imagery.edit.render", qos: .userInitiated)
  static let display = CGColorSpace(name: CGColorSpace.displayP3) ?? CGColorSpaceCreateDeviceRGB()

  /// What Auto does to this photo, worked out from the picture itself. From a small copy: the
  /// answer doesn't depend on the size, and the small copy and the saved photo must get the same.
  static func autoFilters(for image: CIImage) -> [CIFilter] {
    image.autoAdjustmentFilters(options: [.redEye: false])
  }

  static func output(_ source: CIImage, edit: PhotoEdit, auto: [CIFilter]) -> CIImage {
    finished(cropped(turned(colored(source, edit: edit, auto: auto), edit: edit), edit: edit), edit: edit)
  }

  static func picture(_ image: CIImage) -> CGImage? {
    context.createCGImage(image, from: image.extent, format: .RGBA8, colorSpace: display)
  }

  static func colored(_ source: CIImage, edit: PhotoEdit, auto: [CIFilter]) -> CIImage {
    let extent = source.extent
    // Radii are in pixels: scaled, so the small copy looks as the whole photo will.
    let scale = max(extent.width, extent.height) / 3000
    var image = source

    let autoAmount = edit.amount("auto")
    if autoAmount > 0, !auto.isEmpty {
      var enhanced = image
      for filter in auto {
        filter.setValue(enhanced, forKey: kCIInputImageKey)
        enhanced = filter.outputImage ?? enhanced
      }
      image = mix(enhanced.cropped(to: extent), over: image, amount: autoAmount)
    }

    let exposure = edit.amount("exposure")
    if exposure != 0 {
      let filter = CIFilter.exposureAdjust()
      filter.inputImage = image
      filter.ev = Float(exposure * 1.5)
      image = filter.outputImage ?? image
    }

    // Brilliance opens the shadows and holds the highlights back, with a little contrast.
    let brilliance = edit.amount("brilliance")
    let highlights = edit.amount("highlights")
    let shadows = edit.amount("shadows")
    image = lit(
      image,
      shadows: max(-1, min(1, shadows * 0.8 + brilliance * 0.5)),
      highlights: max(0.3, min(1, 1 + min(highlights, 0) * 0.7 - max(brilliance, 0) * 0.3))
    )

    let warmth = edit.amount("warmth")
    let tint = edit.amount("tint")
    if warmth != 0 || tint != 0 {
      image = balanced(image, warmth: warmth, tint: tint)
    }

    image = curved(image, brightness: edit.amount("brightness"), lift: max(highlights, 0))
    image = toned(
      image,
      blackPoint: edit.amount("blackPoint"),
      contrast: 0.35 * edit.amount("contrast") + 0.06 * brilliance,
      saturation: edit.amount("saturation")
    )
    image = vibrant(image, edit.amount("vibrance"))

    let noise = edit.amount("noiseReduction")
    if noise > 0 {
      let filter = CIFilter.noiseReduction()
      filter.inputImage = image.clampedToExtent()
      filter.noiseLevel = Float(0.06 * noise)
      filter.sharpness = 0.4
      image = filter.outputImage?.cropped(to: extent) ?? image
    }
    let definition = edit.amount("definition")
    if definition > 0 {
      let filter = CIFilter.unsharpMask()
      filter.inputImage = image.clampedToExtent()
      filter.radius = Float(max(2, 40 * scale))
      filter.intensity = Float(0.5 * definition)
      image = filter.outputImage?.cropped(to: extent) ?? image
    }
    let sharpness = edit.amount("sharpness")
    if sharpness > 0 {
      let filter = CIFilter.sharpenLuminance()
      filter.inputImage = image.clampedToExtent()
      filter.radius = Float(max(0.6, 2 * scale))
      filter.sharpness = Float(0.8 * sharpness)
      image = filter.outputImage?.cropped(to: extent) ?? image
    }

    if let name = edit.filter, edit.filterAmount > 0 {
      image = mix(look(name, on: image).cropped(to: extent), over: image, amount: CGFloat(edit.filterAmount / 100))
    }
    return image
  }

  /// The photo flipped, then turned in quarter turns clockwise, its corner back at the origin.
  static func turned(_ image: CIImage, edit: PhotoEdit) -> CIImage {
    var result = image
    if edit.flip {
      result = result.transformed(by: CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: 0, ty: 0))
    }
    for _ in 0..<edit.turns {
      // Core Image's y runs up: a quarter turn clockwise as seen takes (x, y) to (y, -x).
      result = result.transformed(by: CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: 0))
    }
    let origin = result.extent.origin
    return result.transformed(by: CGAffineTransform(translationX: -origin.x, y: -origin.y))
  }

  /// The part of the turned photo the crop keeps, upright, its corner at the origin.
  static func cropped(_ image: CIImage, edit: PhotoEdit) -> CIImage {
    let bounds = image.extent.size
    let crop = CropGeometry(edit.crop, in: bounds)
    let size = CGSize(width: max(1, crop.size.width.rounded()), height: max(1, crop.size.height.rounded()))
    // The crop's centre is measured from the photo's top, and Core Image's y from its bottom.
    let transform = CGAffineTransform(translationX: -crop.center.x, y: -(bounds.height - crop.center.y))
      .concatenating(CGAffineTransform(rotationAngle: edit.angle))
      .concatenating(CGAffineTransform(translationX: size.width / 2, y: size.height / 2))
    // Clamped: a crop against the photo's edge would otherwise take a hairline of nothing with it.
    return image.clampedToExtent().transformed(by: transform).cropped(to: CGRect(origin: .zero, size: size))
  }

  static func finished(_ image: CIImage, edit: PhotoEdit) -> CIImage {
    let vignette = edit.amount("vignette")
    guard vignette != 0 else {
      return image
    }
    let filter = CIFilter.vignette()
    filter.inputImage = image
    filter.intensity = Float(vignette)
    filter.radius = 1.6
    return filter.outputImage?.cropped(to: image.extent) ?? image
  }

  private static func mix(_ image: CIImage, over background: CIImage, amount: CGFloat) -> CIImage {
    guard amount < 1 else {
      return image
    }
    let filter = CIFilter.mix()
    filter.inputImage = image
    filter.backgroundImage = background
    filter.amount = Float(amount)
    return filter.outputImage ?? image
  }

  /// `shadows` from -1 to 1, none at 0; `highlights` from 0.3 to 1, untouched at 1.
  private static func lit(_ image: CIImage, shadows: CGFloat, highlights: CGFloat) -> CIImage {
    guard shadows != 0 || highlights != 1 else {
      return image
    }
    let filter = CIFilter.highlightShadowAdjust()
    filter.inputImage = image
    filter.shadowAmount = Float(shadows)
    filter.highlightAmount = Float(highlights)
    return filter.outputImage?.cropped(to: image.extent) ?? image
  }

  /// Warmer and cooler, towards magenta and green, as gains on the three colours that leave a
  /// grey as light as it was.
  private static func balanced(_ image: CIImage, warmth: CGFloat, tint: CGFloat) -> CIImage {
    var red = (1 + 0.22 * warmth) * (1 + 0.08 * tint)
    var green = (1 + 0.02 * warmth) * (1 - 0.16 * tint)
    var blue = (1 - 0.26 * warmth) * (1 + 0.08 * tint)
    let light = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    red /= light
    green /= light
    blue /= light
    let filter = CIFilter.colorMatrix()
    filter.inputImage = image
    filter.rVector = CIVector(x: red, y: 0, z: 0, w: 0)
    filter.gVector = CIVector(x: 0, y: green, z: 0, w: 0)
    filter.bVector = CIVector(x: 0, y: 0, z: blue, w: 0)
    filter.aVector = CIVector(x: 0, y: 0, z: 0, w: 1)
    filter.biasVector = CIVector(x: 0, y: 0, z: 0, w: 0)
    return filter.outputImage ?? image
  }

  /// Brightness moves the middle of the tones and leaves black and white where they are; `lift`
  /// raises the lighter ones alone. Core Image applies the curve to the tones as the eye sees them.
  private static func curved(_ image: CIImage, brightness: CGFloat, lift: CGFloat) -> CIImage {
    guard brightness != 0 || lift != 0 else {
      return image
    }
    let filter = CIFilter.toneCurve()
    filter.inputImage = image
    filter.point0 = CGPoint(x: 0, y: 0)
    filter.point1 = CGPoint(x: 0.25, y: 0.25 + 0.09 * brightness)
    filter.point2 = CGPoint(x: 0.5, y: 0.5 + 0.13 * brightness + 0.03 * lift)
    filter.point3 = CGPoint(x: 0.75, y: 0.75 + 0.09 * brightness + 0.11 * lift)
    filter.point4 = CGPoint(x: 1, y: 1)
    return filter.outputImage ?? image
  }

  /// Black point, contrast and saturation, worked on the tones as the eye sees them: on the
  /// light as it was recorded, contrast turns about a grey far lighter than the middle one, and
  /// more of it darkens the whole picture.
  private static func toned(_ source: CIImage, blackPoint: CGFloat = 0, contrast: CGFloat = 0, saturation: CGFloat = 0) -> CIImage {
    guard blackPoint != 0 || contrast != 0 || saturation != 0 else {
      return source
    }
    let encode = CIFilter.linearToSRGBToneCurve()
    encode.inputImage = source
    var image = encode.outputImage ?? source
    if blackPoint != 0 {
      // Deeper, what was this dark becomes black; lighter, black is raised to it.
      let edge = abs(blackPoint) * 0.14
      let gain = blackPoint > 0 ? 1 / (1 - edge) : 1 - edge
      let bias = blackPoint > 0 ? -edge / (1 - edge) : edge
      let filter = CIFilter.colorMatrix()
      filter.inputImage = image
      filter.rVector = CIVector(x: gain, y: 0, z: 0, w: 0)
      filter.gVector = CIVector(x: 0, y: gain, z: 0, w: 0)
      filter.bVector = CIVector(x: 0, y: 0, z: gain, w: 0)
      filter.aVector = CIVector(x: 0, y: 0, z: 0, w: 1)
      filter.biasVector = CIVector(x: bias, y: bias, z: bias, w: 0)
      image = filter.outputImage ?? image
    }
    if contrast != 0 || saturation != 0 {
      let filter = CIFilter.colorControls()
      filter.inputImage = image
      filter.brightness = 0
      filter.contrast = Float(1 + contrast)
      filter.saturation = Float(1 + saturation)
      image = filter.outputImage ?? image
    }
    let decode = CIFilter.sRGBToneCurveToLinear()
    decode.inputImage = image
    return decode.outputImage ?? source
  }

  private static func vibrant(_ image: CIImage, _ amount: CGFloat) -> CIImage {
    guard amount != 0 else {
      return image
    }
    let filter = CIFilter.vibrance()
    filter.inputImage = image
    filter.amount = Float(amount)
    return filter.outputImage ?? image
  }

  /// A filter by the name an edit keeps it under. One this build doesn't know leaves the picture
  /// as it is.
  private static func look(_ name: String, on image: CIImage) -> CIImage {
    switch name {
    case "vivid":
      return toned(vibrant(image, 0.35), contrast: 0.1, saturation: 0.22)
    case "vividWarm":
      return balanced(look("vivid", on: image), warmth: 0.3, tint: 0)
    case "vividCool":
      return balanced(look("vivid", on: image), warmth: -0.3, tint: 0)
    case "dramatic":
      return toned(lit(image, shadows: -0.35, highlights: 0.8), contrast: 0.2, saturation: -0.2)
    case "dramaticWarm":
      return balanced(look("dramatic", on: image), warmth: 0.3, tint: 0)
    case "dramaticCool":
      return balanced(look("dramatic", on: image), warmth: -0.3, tint: 0)
    case "mono":
      let filter = CIFilter.photoEffectMono()
      filter.inputImage = image
      return filter.outputImage ?? image
    case "silvertone":
      let filter = CIFilter.photoEffectTonal()
      filter.inputImage = image
      return filter.outputImage ?? image
    case "noir":
      let filter = CIFilter.photoEffectNoir()
      filter.inputImage = image
      return filter.outputImage ?? image
    default:
      return image
    }
  }
}
