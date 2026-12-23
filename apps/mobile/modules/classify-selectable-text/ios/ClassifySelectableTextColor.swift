import UIKit

enum ClassifySelectableTextColor {
  static func parse(_ value: String?) -> UIColor? {
    guard let raw = value?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    let lowered = raw.lowercased()
    if lowered == "default" {
      return nil
    }
    if lowered == "transparent" {
      return .clear
    }
    if lowered.hasPrefix("#") {
      return parseHex(String(lowered.dropFirst()))
    }
    if lowered.hasPrefix("rgb(") || lowered.hasPrefix("rgba(") {
      return parseRGB(lowered)
    }
    return nil
  }

  private static func parseHex(_ hex: String) -> UIColor? {
    let chars = Array(hex)
    guard chars.count == 3 || chars.count == 4 || chars.count == 6 || chars.count == 8 else {
      return nil
    }
    let values = chars.compactMap { $0.hexDigitValue }
    guard values.count == chars.count else {
      return nil
    }
    if values.count == 3 || values.count == 4 {
      return makeColor(values.map { $0 * 17 })
    }
    let pairs = stride(from: 0, to: values.count, by: 2).map { values[$0] * 16 + values[$0 + 1] }
    return makeColor(pairs)
  }

  private static func makeColor(_ channels: [Int]) -> UIColor {
    let red = CGFloat(channels[0]) / 255.0
    let green = CGFloat(channels[1]) / 255.0
    let blue = CGFloat(channels[2]) / 255.0
    let alpha = channels.count > 3 ? CGFloat(channels[3]) / 255.0 : 1.0
    return UIColor(red: red, green: green, blue: blue, alpha: alpha)
  }

  private static func parseRGB(_ value: String) -> UIColor? {
    guard let open = value.firstIndex(of: "("), value.hasSuffix(")") else {
      return nil
    }
    let name = value[value.startIndex..<open]
    guard name == "rgb" || name == "rgba" else {
      return nil
    }
    let body = value[value.index(after: open)..<value.index(before: value.endIndex)]
    let parts: [String]
    if body.contains(",") {
      let rawParts = body.split(separator: ",", omittingEmptySubsequences: false)
        .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
      guard rawParts.count == 3 || rawParts.count == 4 else {
        return nil
      }
      parts = rawParts
    } else {
      let slashParts = body.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        .map { String($0) }
      guard let firstPart = slashParts.first else {
        return nil
      }
      let channels = firstPart
        .split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" })
        .map { String($0) }
      guard channels.count == 3 else {
        return nil
      }
      if slashParts.count == 2 {
        let alpha = slashParts[1].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !alpha.isEmpty else {
          return nil
        }
        parts = channels + [alpha]
      } else {
        parts = channels
      }
    }
    guard parts.count == 3 || parts.count == 4 else {
      return nil
    }
    guard let red = channel(parts[0]), let green = channel(parts[1]), let blue = channel(parts[2]) else {
      return nil
    }
    let alpha: CGFloat
    if parts.count == 4 {
      guard let parsedAlpha = alphaValue(parts[3]) else {
        return nil
      }
      alpha = parsedAlpha
    } else {
      alpha = 1.0
    }
    return UIColor(red: red, green: green, blue: blue, alpha: alpha)
  }

  private static func channel(_ value: String) -> CGFloat? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return nil
    }
    let isPercent = trimmed.hasSuffix("%")
    let numberString = isPercent ? String(trimmed.dropLast()) : trimmed
    guard let number = Double(numberString), number.isFinite else {
      return nil
    }
    let normalized = isPercent ? number / 100.0 : number / 255.0
    return CGFloat(min(max(normalized, 0.0), 1.0))
  }

  private static func alphaValue(_ value: String) -> CGFloat? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return nil
    }
    let isPercent = trimmed.hasSuffix("%")
    let numberString = isPercent ? String(trimmed.dropLast()) : trimmed
    guard let number = Double(numberString), number.isFinite else {
      return nil
    }
    let normalized = isPercent ? number / 100.0 : number
    return CGFloat(min(max(normalized, 0.0), 1.0))
  }
}
