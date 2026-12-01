import Foundation

/// ThumbHash's decoder (github.com/evanw/thumbhash, `thumbHashToRGBA`), ported line for line: the
/// server sends every photo's ThumbHash in the feed, about 25 bytes, and the grid paints it while
/// the real thumbnail is on its way.
enum ThumbHash {
  /// The picture a ThumbHash holds, as RGBA (not premultiplied), at most 32 pixels on a side.
  static func decode(_ hash: [UInt8]) -> (width: Int, height: Int, rgba: [UInt8])? {
    guard hash.count >= 5 else {
      return nil
    }
    // A byte past the end reads as 0, as JavaScript's undefined does under its bit operators.
    func byte(_ index: Int) -> Int {
      index < hash.count ? Int(hash[index]) : 0
    }
    let header24 = byte(0) | (byte(1) << 8) | (byte(2) << 16)
    let header16 = byte(3) | (byte(4) << 8)
    let lDC = Double(header24 & 63) / 63
    let pDC = Double((header24 >> 6) & 63) / 31.5 - 1
    let qDC = Double((header24 >> 12) & 63) / 31.5 - 1
    let lScale = Double((header24 >> 18) & 31) / 31
    let hasAlpha = (header24 >> 23) != 0
    let pScale = Double((header16 >> 3) & 63) / 63
    let qScale = Double((header16 >> 9) & 63) / 63
    let isLandscape = (header16 >> 15) != 0
    let lx = max(3, isLandscape ? (hasAlpha ? 5 : 7) : header16 & 7)
    let ly = max(3, isLandscape ? header16 & 7 : (hasAlpha ? 5 : 7))
    let aDC = hasAlpha ? Double(byte(5) & 15) / 15 : 1
    let aScale = Double(byte(5) >> 4) / 15

    // The varying factors, saturation boosted by 1.25 to make up for quantization.
    let acStart = hasAlpha ? 6 : 5
    var acIndex = 0
    func decodeChannel(_ nx: Int, _ ny: Int, _ scale: Double) -> [Double] {
      var ac: [Double] = []
      for cy in 0..<ny {
        var cx = cy > 0 ? 0 : 1
        while cx * ny < nx * (ny - cy) {
          let value = (byte(acStart + (acIndex >> 1)) >> ((acIndex & 1) << 2)) & 15
          acIndex += 1
          ac.append((Double(value) / 7.5 - 1) * scale)
          cx += 1
        }
      }
      return ac
    }
    let lAC = decodeChannel(lx, ly, lScale)
    let pAC = decodeChannel(3, 3, pScale * 1.25)
    let qAC = decodeChannel(3, 3, qScale * 1.25)
    let aAC = hasAlpha ? decodeChannel(5, 5, aScale) : []

    // Decoded with the DCT, into RGB.
    let ratio = approximateAspectRatio(hash)
    let width = Int((ratio > 1 ? 32 : 32 * ratio).rounded())
    let height = Int((ratio > 1 ? 32 / ratio : 32).rounded())
    guard width > 0, height > 0 else {
      return nil
    }
    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    let nx = max(lx, hasAlpha ? 5 : 3)
    let ny = max(ly, hasAlpha ? 5 : 3)
    var fx = [Double](repeating: 0, count: nx)
    var fy = [Double](repeating: 0, count: ny)
    var i = 0
    for y in 0..<height {
      for x in 0..<width {
        var l = lDC
        var p = pDC
        var q = qDC
        var a = aDC
        for cx in 0..<nx {
          fx[cx] = cos(Double.pi / Double(width) * (Double(x) + 0.5) * Double(cx))
        }
        for cy in 0..<ny {
          fy[cy] = cos(Double.pi / Double(height) * (Double(y) + 0.5) * Double(cy))
        }
        var j = 0
        for cy in 0..<ly {
          var cx = cy > 0 ? 0 : 1
          let fy2 = fy[cy] * 2
          while cx * ly < lx * (ly - cy) {
            l += lAC[j] * fx[cx] * fy2
            cx += 1
            j += 1
          }
        }
        j = 0
        for cy in 0..<3 {
          var cx = cy > 0 ? 0 : 1
          let fy2 = fy[cy] * 2
          while cx < 3 - cy {
            let f = fx[cx] * fy2
            p += pAC[j] * f
            q += qAC[j] * f
            cx += 1
            j += 1
          }
        }
        if hasAlpha {
          j = 0
          for cy in 0..<5 {
            var cx = cy > 0 ? 0 : 1
            let fy2 = fy[cy] * 2
            while cx < 5 - cy {
              a += aAC[j] * fx[cx] * fy2
              cx += 1
              j += 1
            }
          }
        }
        let b = l - 2 / 3 * p
        let r = (3 * l - b + q) / 2
        let g = r - q
        rgba[i] = UInt8(max(0, 255 * min(1, r)))
        rgba[i + 1] = UInt8(max(0, 255 * min(1, g)))
        rgba[i + 2] = UInt8(max(0, 255 * min(1, b)))
        rgba[i + 3] = UInt8(max(0, 255 * min(1, a)))
        i += 4
      }
    }
    return (width, height, rgba)
  }

  static func approximateAspectRatio(_ hash: [UInt8]) -> Double {
    guard hash.count >= 5 else {
      return 1
    }
    let header = Int(hash[3])
    let hasAlpha = (hash[2] & 0x80) != 0
    let isLandscape = (hash[4] & 0x80) != 0
    let lx = isLandscape ? (hasAlpha ? 5 : 7) : header & 7
    let ly = isLandscape ? header & 7 : (hasAlpha ? 5 : 7)
    return ly == 0 ? 1 : Double(lx) / Double(ly)
  }
}
