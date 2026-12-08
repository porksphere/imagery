import Foundation

// Holds EditMath to packages/edit/vectors.json, the pictures every renderer of an edit has to make
// byte for byte. Built on its own, away from the app (swift.yml):
//   swiftc -O ../ios/EditMath.swift main.swift -o edit-vectors && ./edit-vectors ../../../../../packages/edit/vectors.json
// With `time` after the path it also says how long a screen-sized picture takes to draw.

func number(_ value: Any?) -> Double {
  if let value = value as? Double {
    return value
  }
  if let value = value as? Int {
    return Double(value)
  }
  return (value as? NSNumber)?.doubleValue ?? .nan
}

func picture(_ rgb: [UInt8], width: Int, height: Int, channels: Int) -> EditMath.Picture {
  let made = EditMath.Picture(width: width, height: height, channels: channels)
  for i in 0..<(width * height) {
    for c in 0..<3 {
      made.pixels[i * channels + c] = rgb[i * 3 + c]
    }
    if channels == 4 {
      made.pixels[i * 4 + 3] = 255
    }
  }
  return made
}

func bytes(_ value: Any?) -> [UInt8] {
  [UInt8](Data(base64Encoded: (value as? String) ?? "") ?? Data())
}

func edit(_ value: Any?) -> EditMath.Edit {
  let from = (value as? [String: Any]) ?? [:]
  var made = EditMath.Edit()
  for (name, amount) in (from["adjust"] as? [String: Any]) ?? [:] {
    made.adjust[name] = number(amount)
  }
  let crop = (from["crop"] as? [String: Any]) ?? [:]
  made.cropX = number(crop["x"])
  made.cropY = number(crop["y"])
  made.cropWidth = number(crop["width"])
  made.cropHeight = number(crop["height"])
  made.straighten = number(from["straighten"])
  made.turns = Int(number(from["turns"]))
  made.flip = (from["flip"] as? Bool) ?? false
  return made
}

func hex(_ value: Double) -> String {
  let digits = String(value.bitPattern, radix: 16)
  return String(repeating: "0", count: 16 - digits.count) + digits
}

let arguments = CommandLine.arguments
guard arguments.count >= 2, let data = FileManager.default.contents(atPath: arguments[1]),
  let file = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
else {
  print("usage: edit-vectors <vectors.json> [time]")
  exit(2)
}

var failures = 0
func failed(_ what: String) {
  failures += 1
  print("DIFFERS  \(what)")
}

let maths = (file["maths"] as? [[String: Any]]) ?? []
for entry in maths {
  let of = (entry["of"] as? String) ?? ""
  let given: [String] = (entry["at"] as? [String]) ?? []
  let at: [Double] = given.map { Double(bitPattern: UInt64($0, radix: 16) ?? 0) }
  let got: Double
  switch of {
  case "ln": got = EditMath.ln(at[0])
  case "exp": got = EditMath.exp(at[0])
  case "pow": got = EditMath.pow(at[0], at[1])
  case "sin": got = EditMath.sin(at[0])
  case "cos": got = EditMath.cos(at[0])
  default: got = .nan
  }
  let wanted = (entry["bits"] as? String) ?? ""
  if hex(got) != wanted {
    failed("\(of)(\(at)) is \(hex(got)), not \(wanted)")
  }
}

/// A photo's curves summed up as vectors.ts sums them: for each colour, the light of every byte as
/// the eight bytes of a double, then the byte of every tone.
func sum(of tones: EditMath.Tones) -> String {
  var got: UInt32 = 0x811c_9dc5
  for c in 0..<3 {
    for light in tones.light[c] {
      for n in 0..<8 {
        got = (got ^ UInt32((light.bitPattern >> UInt64(56 - n * 8)) & 255)) &* 0x0100_0193
      }
    }
    for byte in tones.byte[c] {
      got = (got ^ UInt32(byte)) &* 0x0100_0193
    }
  }
  let digits = String(got, radix: 16)
  return String(repeating: "0", count: 8 - digits.count) + digits
}

let profiles = (file["profiles"] as? [[String: Any]]) ?? []
var curves: [String: EditMath.Tones] = [:]
for entry in profiles {
  let name = (entry["name"] as? String) ?? ""
  let colours = EditMath.colours(of: bytes(entry["bytes"]))
  let own = (entry["own"] as? Bool) ?? false
  if (colours != nil) != own {
    failed("\(name) \(own ? "is" : "is not") edited in its own colours")
  }
  let wanted = (entry["displayP3"] as? Bool) ?? false
  if (colours?.displayP3 ?? false) != wanted {
    failed("\(name) \(wanted ? "is" : "is not") Display P3")
  }
  let summed = entry["tones"] as? String
  let got = colours?.tones.map { sum(of: $0) }
  if got != summed {
    failed("\(name) has curves that sum to \(got ?? "nothing"), not \(summed ?? "nothing")")
  }
  curves[name] = colours?.tones
}

let pictures = (file["pictures"] as? [String: [String: Any]]) ?? [:]
func source(_ name: String, channels: Int) -> EditMath.Picture {
  let from = pictures[name] ?? [:]
  return picture(bytes(from["pixels"]), width: Int(number(from["width"])), height: Int(number(from["height"])), channels: channels)
}

let cases = (file["cases"] as? [[String: Any]]) ?? []
for entry in cases {
  let name = (entry["name"] as? String) ?? ""
  let wanted = bytes(entry["pixels"])
  // A large picture is kept as a sum of its bytes (FNV-1a over the three colours), not whole.
  let sum = entry["sum"] as? String
  let width = Int(number(entry["width"]))
  let height = Int(number(entry["height"]))
  for channels in [3, 4] {
    let drawn = EditMath.rendered(
      source((entry["picture"] as? String) ?? "", channels: channels),
      edit(entry["edit"]),
      perPixel: number(entry["perPixel"]),
      longSide: number(entry["longSide"]),
      tones: (entry["profile"] as? String).flatMap { curves[$0] }
    )
    guard drawn.width == width, drawn.height == height else {
      failed("\(name) (\(channels) bytes a pixel) is \(drawn.width)x\(drawn.height), not \(width)x\(height)")
      continue
    }
    if let sum {
      var got: UInt32 = 0x811c_9dc5
      for i in 0..<(width * height) {
        for c in 0..<3 {
          got = (got ^ UInt32(drawn.pixels[i * channels + c])) &* 0x0100_0193
        }
      }
      let digits = String(got, radix: 16)
      let made = String(repeating: "0", count: 8 - digits.count) + digits
      if made != sum {
        failed("\(name) (\(channels) bytes a pixel) sums to \(made), not \(sum)")
      }
      continue
    }
    var differing = 0
    var most = 0
    var first = ""
    for i in 0..<(width * height) {
      for c in 0..<3 {
        let got = Int(drawn.pixels[i * channels + c])
        let want = Int(wanted[i * 3 + c])
        if got != want {
          differing += 1
          most = max(most, abs(got - want))
          if first.isEmpty {
            first = "first at (\(i % width), \(i / width)) colour \(c): \(got), not \(want)"
          }
        }
      }
      if channels == 4, drawn.pixels[i * 4 + 3] != 255 {
        differing += 1
        if first.isEmpty {
          first = "the fourth byte at (\(i % width), \(i / width)) is \(drawn.pixels[i * 4 + 3])"
        }
      }
    }
    if differing > 0 {
      failed("\(name) (\(channels) bytes a pixel): \(differing) bytes of \(wanted.count), by up to \(most); \(first)")
    }
  }
}

print(
  "\(maths.count) of the functions, \(profiles.count) colour profiles, \(cases.count) edits, each with three and four bytes a pixel: \(failures == 0 ? "all the same" : "\(failures) differ")"
)

if arguments.count > 2, arguments[2] == "time" {
  func timed(_ what: String, _ edit: EditMath.Edit, width: Int, height: Int) {
    let photo = EditMath.Picture(width: width, height: height, channels: 4)
    var state: UInt32 = 5
    for i in 0..<photo.count {
      state = state &* 1_664_525 &+ 1_013_904_223
      photo.pixels[i] = UInt8((i / 4 % width * 255 / width + Int(state >> 28)) & 255)
    }
    let start = Date()
    let made = EditMath.rendered(photo, edit, perPixel: Double(width) / 4032, longSide: 4032)
    print("\(what), \(width)x\(height) to \(made.width)x\(made.height): \(Int(Date().timeIntervalSince(start) * 1000)) ms")
  }
  var colour = EditMath.Edit()
  colour.adjust = ["exposure": 20, "shadows": 30, "contrast": 15, "saturation": 20, "vibrance": 20, "warmth": 10, "vignette": 30]
  var all = colour
  all.adjust["sharpness"] = 50
  all.adjust["definition"] = 40
  all.adjust["noiseReduction"] = 30
  var tilted = all
  tilted.straighten = 6
  tilted.cropWidth = 0.8
  tilted.cropHeight = 0.8
  tilted.turns = 1
  for (width, height) in [(1024, 768), (2048, 1536), (4032, 3024)] {
    timed("colour", colour, width: width, height: height)
    timed("colour and detail", all, width: width, height: height)
    timed("turned, tilted, colour and detail", tilted, width: width, height: height)
  }
}

exit(failures == 0 ? 0 : 1)
