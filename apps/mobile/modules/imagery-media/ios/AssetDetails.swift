import CoreLocation
import ImageIO
import MapKit
import Photos
import UIKit

/// What Photos' info panel says about a photo on this iPhone: its file, where it was taken, and
/// what the camera recorded. All of it is read from PhotoKit and the original's own metadata, and
/// none of it leaves the phone.
enum AssetDetails {
  private static let lock = NSLock()
  private static var places: [String: String] = [:]

  /// The asset's shape, kind, file and place, and with `exif` what the camera recorded, which means
  /// reading the original (left out for one that is only in iCloud).
  static func read(_ localID: String, exif: Bool) async -> [String: Any]? {
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localID], options: nil).firstObject else {
      return nil
    }
    let subtypes = asset.mediaSubtypes
    var details: [String: Any] = [
      "width": asset.pixelWidth,
      "height": asset.pixelHeight,
      "video": asset.mediaType == .video,
      "live": subtypes.contains(.photoLive),
      "portrait": subtypes.contains(.photoDepthEffect),
      "hdr": subtypes.contains(.photoHDR),
      "panorama": subtypes.contains(.photoPanorama),
      "screenshot": subtypes.contains(.photoScreenshot),
      "duration": asset.duration * 1000,
    ]
    if let created = asset.creationDate {
      details["created"] = created.timeIntervalSince1970 * 1000
    }
    if let location = asset.location {
      details["latitude"] = location.coordinate.latitude
      details["longitude"] = location.coordinate.longitude
    }
    let resources = PHAssetResource.assetResources(for: asset)
    let primary = asset.mediaType == .video ? PHAssetResourceType.video : PHAssetResourceType.photo
    if let original = resources.first(where: { $0.type == primary }) ?? resources.first {
      details["filename"] = original.originalFilename
      details["format"] = formatName(original.uniformTypeIdentifier)
      // Not in PhotoKit's headers, but on every resource since iOS 10.
      if let size = original.value(forKey: "fileSize") as? NSNumber {
        details["size"] = size.doubleValue
      }
    }
    if exif, asset.mediaType == .image {
      for (key, value) in await cameraDetails(asset) {
        details[key] = value
      }
    }
    return details
  }

  private static func formatName(_ type: String) -> String {
    switch type {
    case "public.heic", "public.heif": return "HEIF"
    case "public.jpeg": return "JPEG"
    case "public.png": return "PNG"
    case "com.adobe.raw-image", "com.apple.raw-image": return "RAW"
    case "com.apple.quicktime-movie": return "HEVC"
    case "public.mpeg-4": return "MP4"
    default: return type.split(separator: ".").last.map { $0.uppercased() } ?? ""
    }
  }

  /// The camera, lens and exposure out of the original's metadata.
  private static func cameraDetails(_ asset: PHAsset) async -> [String: Any] {
    await withCheckedContinuation { continuation in
      let options = PHImageRequestOptions()
      options.isNetworkAccessAllowed = false
      options.version = .original
      options.deliveryMode = .highQualityFormat
      PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
        guard let data,
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any]
        else {
          continuation.resume(returning: [:])
          return
        }
        var found: [String: Any] = [:]
        if let tiff = properties[kCGImagePropertyTIFFDictionary as String] as? [String: Any] {
          found["make"] = tiff[kCGImagePropertyTIFFMake as String] as? String
          found["model"] = tiff[kCGImagePropertyTIFFModel as String] as? String
        }
        if let exif = properties[kCGImagePropertyExifDictionary as String] as? [String: Any] {
          found["lens"] = exif[kCGImagePropertyExifLensModel as String] as? String
          found["iso"] = (exif[kCGImagePropertyExifISOSpeedRatings as String] as? [NSNumber])?.first?.doubleValue
          found["aperture"] = (exif[kCGImagePropertyExifFNumber as String] as? NSNumber)?.doubleValue
          found["exposure"] = (exif[kCGImagePropertyExifExposureTime as String] as? NSNumber)?.doubleValue
          found["focalLength"] = (exif[kCGImagePropertyExifFocalLength as String] as? NSNumber)?.doubleValue
          found["focalLength35"] = (exif[kCGImagePropertyExifFocalLenIn35mmFilm as String] as? NSNumber)?.doubleValue
          found["exposureBias"] = (exif[kCGImagePropertyExifExposureBiasValue as String] as? NSNumber)?.doubleValue
        }
        continuation.resume(returning: found.compactMapValues { $0 })
      }
    }
  }

  /// A small map of where a photo was taken, with a pin, as a file the panel shows as a picture;
  /// `meters` across, a street's worth unless asked for more.
  static func mapSnapshot(latitude: Double, longitude: Double, width: Double, height: Double, scale: Double, dark: Bool, meters: Double = 1800) async -> String? {
    let center = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    let options = MKMapSnapshotter.Options()
    options.region = MKCoordinateRegion(center: center, latitudinalMeters: meters, longitudinalMeters: meters)
    options.size = CGSize(width: width, height: height)
    options.traitCollection = UITraitCollection(traitsFrom: [
      UITraitCollection(userInterfaceStyle: dark ? .dark : .light),
      UITraitCollection(displayScale: scale),
    ])
    guard let snapshot = try? await MKMapSnapshotter(options: options).start() else {
      return nil
    }
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    let image = UIGraphicsImageRenderer(size: options.size, format: format).image { _ in
      snapshot.image.draw(at: .zero)
      let point = snapshot.point(for: center)
      UIColor.white.setFill()
      UIBezierPath(ovalIn: CGRect(x: point.x - 9, y: point.y - 9, width: 18, height: 18)).fill()
      UIColor.systemRed.setFill()
      UIBezierPath(ovalIn: CGRect(x: point.x - 6.5, y: point.y - 6.5, width: 13, height: 13)).fill()
    }
    let name = String(format: "imagery-map-%.5f-%.5f-%dx%d-%@.png", latitude, longitude, Int(width), Int(height), dark ? "dark" : "light")
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
    guard let data = image.pngData(), (try? data.write(to: url)) != nil else {
      return nil
    }
    return url.absoluteString
  }

  /// The town a photo was taken in, as Photos titles it, or the nearest name that there is.
  static func placeName(latitude: Double, longitude: Double) async -> String? {
    let key = String(format: "%.3f,%.3f", latitude, longitude)
    lock.lock()
    let cached = places[key]
    lock.unlock()
    if let cached {
      return cached
    }
    let location = CLLocation(latitude: latitude, longitude: longitude)
    guard let placemark = try? await CLGeocoder().reverseGeocodeLocation(location).first else {
      return nil
    }
    guard let name = placemark.locality ?? placemark.subAdministrativeArea ?? placemark.administrativeArea ?? placemark.country else {
      return nil
    }
    lock.lock()
    places[key] = name
    lock.unlock()
    return name
  }
}
