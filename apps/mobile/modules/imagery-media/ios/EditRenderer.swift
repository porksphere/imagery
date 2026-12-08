import CoreGraphics
import Foundation
import ImageIO

/// Between the photo library's pictures and `EditMath`, which draws every edit: a photo's pixels
/// read out as the bytes an edit is defined on, and a drawn picture handed back as an image.
/// Nothing here changes a pixel; what an edit does to one is `EditMath`'s alone.
enum EditRenderer {
  /// Every picture is drawn on this one queue, a job at a time: each takes every core it can get.
  static let queue = DispatchQueue(label: "imagery.edit.render", qos: .userInitiated)
  static let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  static let displayP3 = CGColorSpace(name: CGColorSpace.displayP3) ?? srgb
  private static let layout = CGImageAlphaInfo.noneSkipLast.rawValue

  /// A copy of the file's picture no longer than `side`, the way up it is seen.
  static func copy(_ source: CGImageSource, side: Int) -> CGImage? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  /// The photo's own width and height in its pixels, the way up it is seen.
  static func size(_ source: CGImageSource) -> (width: Int, height: Int)? {
    guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
      let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
      width > 0, height > 0
    else {
      return nil
    }
    // Orientations 5 to 8 are the photo held on its side.
    let lies = ((properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) >= 5
    return lies ? (height, width) : (width, height)
  }

  /// The colours a photo's edit is worked in: the space its bytes are in, and the curve those
  /// bytes are on where it is not sRGB's.
  struct Colours {
    let space: CGColorSpace
    let tones: EditMath.Tones?
  }

  /// Chosen here as on the server and in a browser, by the photo's colour profile
  /// (`EditMath.colours(of:)`): sRGB for a photo whose colours are sRGB's, and the photo's own for
  /// any other, on its own numbers and its own curve, so the edit is saved with the profile the
  /// photo came with. The screen is shown them by that profile, which is ColorSync's doing.
  static func colours(of image: CGImage) -> Colours {
    guard let own = image.colorSpace, own.model == .rgb, let profile = own.copyICCData(),
      let kept = EditMath.colours(of: [UInt8](profile as Data))
    else {
      return Colours(space: srgb, tones: nil)
    }
    // A space that nothing can be drawn into has no bytes of its own to hand over.
    return own.supportsOutput ? Colours(space: own, tones: kept.tones) : Colours(space: displayP3, tones: nil)
  }

  /// An image's pixels in the colours its edit is worked in, four bytes to a pixel, at the image's
  /// own size or a smaller one.
  static func pixels(_ image: CGImage, in space: CGColorSpace, width: Int? = nil, height: Int? = nil) -> EditMath.Picture? {
    let width = width ?? image.width
    let height = height ?? image.height
    guard width > 0, height > 0 else {
      return nil
    }
    let picture = EditMath.Picture(width: width, height: height, channels: 4)
    let context = CGContext(
      data: picture.pixels,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: width * 4,
      space: space,
      bitmapInfo: layout
    )
    guard let context else {
      return nil
    }
    // The memory is as it was found, and a picture that is see-through in places is drawn over it.
    memset(picture.pixels, 0, picture.count)
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return picture
  }

  /// A picture as an image. The image keeps the picture's memory for as long as it is drawn from.
  static func image(_ picture: EditMath.Picture, in space: CGColorSpace) -> CGImage? {
    guard picture.channels == 4, picture.width > 0, picture.height > 0 else {
      return nil
    }
    let held = Unmanaged.passRetained(picture)
    let provider = CGDataProvider(dataInfo: held.toOpaque(), data: picture.pixels, size: picture.count) { info, _, _ in
      if let info {
        Unmanaged<EditMath.Picture>.fromOpaque(info).release()
      }
    }
    guard let provider else {
      held.release()
      return nil
    }
    return CGImage(
      width: picture.width,
      height: picture.height,
      bitsPerComponent: 8,
      bitsPerPixel: 32,
      bytesPerRow: picture.width * 4,
      space: space,
      bitmapInfo: CGBitmapInfo(rawValue: layout),
      provider: provider,
      decode: nil,
      shouldInterpolate: true,
      intent: .defaultIntent
    )
  }

  /// A copy of the photo as an edit leaves it, at the copy's size: drawn as the whole photo will
  /// look when it is that small. `longSide` is the photo's own longer side. The copy is left as it was.
  static func drawn(_ copy: EditMath.Picture, in colours: Colours, edit: PhotoEdit, longSide: Double) -> CGImage? {
    let perPixel = Double(max(copy.width, copy.height)) / longSide
    return image(EditMath.rendered(copy.copy(), edit.math, perPixel: perPixel, longSide: longSide, tones: colours.tones), in: colours.space)
  }

  /// Writes a picture as a JPEG that carries what the photo's own file says of when, where and
  /// with what it was taken, and the profile of the colours it is in. Which way up it was held is
  /// in its pixels now.
  static func write(_ picture: EditMath.Picture, in space: CGColorSpace, to url: URL, like source: CGImageSource) -> Bool {
    guard let image = Self.image(picture, in: space), let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil) else {
      return false
    }
    let from = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
    var properties: [CFString: Any] = [
      kCGImageDestinationLossyCompressionQuality: 0.93,
      kCGImagePropertyOrientation: 1,
    ]
    for key in [kCGImagePropertyGPSDictionary, kCGImagePropertyIPTCDictionary] {
      if let kept = from[key] {
        properties[key] = kept
      }
    }
    if var exif = from[kCGImagePropertyExifDictionary] as? [CFString: Any] {
      exif[kCGImagePropertyExifPixelXDimension] = picture.width
      exif[kCGImagePropertyExifPixelYDimension] = picture.height
      // sRGB, or "uncalibrated", which is all the tag has to say of any other: the profile says which.
      exif[kCGImagePropertyExifColorSpace] = space === srgb ? 1 : 65535
      properties[kCGImagePropertyExifDictionary] = exif
    }
    if var tiff = from[kCGImagePropertyTIFFDictionary] as? [CFString: Any] {
      tiff[kCGImagePropertyTIFFOrientation] = 1
      properties[kCGImagePropertyTIFFDictionary] = tiff
    }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    return CGImageDestinationFinalize(destination)
  }
}
