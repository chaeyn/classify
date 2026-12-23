import UIKit

enum ClassifySelectableTextFont {
  static func font(
    size: CGFloat,
    weight: String?,
    bold: Bool,
    italic: Bool,
    family: String?,
    monospace: Bool,
    monoFamily: String?
  ) -> UIFont {
    let resolvedWeight = bold ? "700" : (weight ?? "400")
    if monospace {
      let preferred = firstFamily(monoFamily) ?? "Menlo"
      for name in [preferred, "SFMono-Regular"] {
        if let base = UIFont(name: name, size: size) {
          return withTraits(base, weight: resolvedWeight, italic: italic)
        }
      }
      let base = UIFont.monospacedSystemFont(ofSize: size, weight: uiWeight(resolvedWeight))
      return italic ? addingTrait(base, .traitItalic) : base
    }
    if let name = firstFamily(family), let base = UIFont(name: name, size: size) {
      return withTraits(base, weight: resolvedWeight, italic: italic)
    }
    let base = UIFont.systemFont(ofSize: size, weight: uiWeight(resolvedWeight))
    return italic ? addingTrait(base, .traitItalic) : base
  }

  private static func withTraits(_ font: UIFont, weight: String, italic: Bool) -> UIFont {
    let isBold = weight == "600" || weight == "700"
    if !isBold && !italic {
      return font
    }
    var traits = font.fontDescriptor.symbolicTraits
    if isBold {
      traits.insert(.traitBold)
    }
    if italic {
      traits.insert(.traitItalic)
    }
    guard let descriptor = font.fontDescriptor.withSymbolicTraits(traits) else {
      return font
    }
    return UIFont(descriptor: descriptor, size: font.pointSize)
  }

  private static func addingTrait(_ font: UIFont, _ trait: UIFontDescriptor.SymbolicTraits) -> UIFont {
    var traits = font.fontDescriptor.symbolicTraits
    traits.insert(trait)
    guard let descriptor = font.fontDescriptor.withSymbolicTraits(traits) else {
      return font
    }
    return UIFont(descriptor: descriptor, size: font.pointSize)
  }

  private static func uiWeight(_ value: String) -> UIFont.Weight {
    switch value {
    case "500":
      return .medium
    case "600":
      return .semibold
    case "700":
      return .bold
    default:
      return .regular
    }
  }

  private static func firstFamily(_ value: String?) -> String? {
    guard let value else {
      return nil
    }
    let first = value
      .split(separator: ",", maxSplits: 1, omittingEmptySubsequences: true)
      .first
      .map { String($0) } ?? ""
    let stripped = first.trimmingCharacters(in: CharacterSet(charactersIn: "\"' \t\n\r"))
    return stripped.isEmpty ? nil : stripped
  }
}
