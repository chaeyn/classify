import UIKit

struct SelectableTextStyle {
  let fontSize: Double
  let lineHeight: Double?
  let fontWeight: String?
  let textAlign: String?
  let color: UIColor
  let linkColor: UIColor
  let fontFamily: String?
  let monoFontFamily: String?
}

enum ClassifySelectableTextAttributedString {
  static func build(runs: [SelectableRunRecord], style: SelectableTextStyle) -> NSAttributedString {
    let result = NSMutableAttributedString()
    let alignment = textAlignment(style.textAlign)
    var maxLineHeight: CGFloat = 0
    var maxFontLineHeight: CGFloat = 0

    for run in runs where !run.text.isEmpty {
      let size = CGFloat(run.fontSize ?? style.fontSize)
      let font = ClassifySelectableTextFont.font(
        size: size,
        weight: style.fontWeight,
        bold: run.bold,
        italic: run.italic,
        family: style.fontFamily,
        monospace: run.monospace,
        monoFamily: style.monoFontFamily
      )
      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = alignment
      paragraph.lineBreakMode = .byWordWrapping
      let resolvedLineHeight: Double? = run.lineHeight ?? style.lineHeight
      if let resolvedLineHeight = resolvedLineHeight {
        let lineHeight = CGFloat(resolvedLineHeight)
        if lineHeight > 0 {
          paragraph.minimumLineHeight = lineHeight
          paragraph.maximumLineHeight = lineHeight
          maxLineHeight = max(maxLineHeight, lineHeight)
        }
      }
      maxFontLineHeight = max(maxFontLineHeight, font.lineHeight)

      let foreground = color(for: run, style: style)
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: foreground,
        .paragraphStyle: paragraph
      ]
      if run.strikethrough {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        attributes[.strikethroughColor] = foreground
      }
      if let link = run.link, !link.isEmpty {
        if let url = URL(string: link) {
          attributes[.link] = url
        } else {
          attributes[.link] = link
        }
      }
      result.append(NSAttributedString(string: run.text, attributes: attributes))
    }

    if result.length > 0 && maxLineHeight > 0 && maxLineHeight >= maxFontLineHeight {
      result.addAttribute(
        .baselineOffset,
        value: (maxLineHeight - maxFontLineHeight) / 2,
        range: NSRange(location: 0, length: result.length)
      )
    }
    return result
  }

  private static func color(for run: SelectableRunRecord, style: SelectableTextStyle) -> UIColor {
    if let runColor = ClassifySelectableTextColor.parse(run.color) {
      return runColor
    }
    if let link = run.link, !link.isEmpty {
      return style.linkColor
    }
    return style.color
  }

  private static func textAlignment(_ value: String?) -> NSTextAlignment {
    switch value {
    case "left":
      return .left
    case "center":
      return .center
    case "right":
      return .right
    default:
      return .natural
    }
  }
}
