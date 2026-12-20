import ExpoModulesCore
import UIKit

public final class MaruSelectableTextView: ExpoView, UITextViewDelegate {
  let onLinkPress = EventDispatcher()

  private var needsTextRebuild = true
  private var needsInsetUpdate = true
  private var needsTintUpdate = true

  var runs: [SelectableRunRecord] = [] {
    didSet {
      if !runsEqual(oldValue, runs) {
        needsTextRebuild = true
      }
    }
  }
  var fontSize: Double? {
    didSet {
      if oldValue != fontSize {
        needsTextRebuild = true
      }
    }
  }
  var lineHeight: Double? {
    didSet {
      if oldValue != lineHeight {
        needsTextRebuild = true
      }
    }
  }
  var fontWeight: String? {
    didSet {
      if oldValue != fontWeight {
        needsTextRebuild = true
      }
    }
  }
  var textAlign: String? {
    didSet {
      if oldValue != textAlign {
        needsTextRebuild = true
      }
    }
  }
  var color: String? {
    didSet {
      if oldValue != color {
        needsTextRebuild = true
      }
    }
  }
  var linkColor: String? {
    didSet {
      if oldValue != linkColor {
        needsTextRebuild = true
      }
    }
  }
  var selectionColor: String? {
    didSet {
      if oldValue != selectionColor {
        needsTintUpdate = true
      }
    }
  }
  var fontFamily: String? {
    didSet {
      if oldValue != fontFamily {
        needsTextRebuild = true
      }
    }
  }
  var monoFontFamily: String? {
    didSet {
      if oldValue != monoFontFamily {
        needsTextRebuild = true
      }
    }
  }
  var contentInset = SelectableInsetRecord() {
    didSet {
      if oldValue.top != contentInset.top ||
        oldValue.right != contentInset.right ||
        oldValue.bottom != contentInset.bottom ||
        oldValue.left != contentInset.left {
        needsInsetUpdate = true
      }
    }
  }

  private let textView = UITextView()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false

    textView.frame = bounds
    textView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    textView.isEditable = false
    textView.isSelectable = true
    textView.isScrollEnabled = false
    textView.isUserInteractionEnabled = true
    textView.allowsLinkPreview = false
    textView.scrollsToTop = false
    textView.backgroundColor = .clear
    textView.isOpaque = false
    textView.textContainerInset = .zero
    textView.textContainer.lineFragmentPadding = 0
    textView.textContainer.lineBreakMode = .byWordWrapping
    textView.textContainer.widthTracksTextView = false
    textView.textContainer.heightTracksTextView = false
    textView.layoutManager.usesFontLeading = false
    textView.dataDetectorTypes = []
    textView.adjustsFontForContentSizeCategory = false
    textView.contentInsetAdjustmentBehavior = .never
    textView.delegate = self
    textView.clipsToBounds = false

    addSubview(textView)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    if textView.frame != bounds {
      textView.frame = bounds
    }
    updateTextContainerSize()
  }

  func rebuild() {
    if needsTextRebuild {
      needsTextRebuild = false
      let resolvedLinkColor = MaruSelectableTextColor.parse(linkColor) ?? UIColor.link
      textView.linkTextAttributes = [
        .foregroundColor: resolvedLinkColor,
        .underlineStyle: 0
      ]
      textView.attributedText = MaruSelectableTextAttributedString.build(
        runs: runs,
        style: SelectableTextStyle(
          fontSize: fontSize ?? 16,
          lineHeight: lineHeight,
          fontWeight: fontWeight ?? "400",
          textAlign: textAlign,
          color: MaruSelectableTextColor.parse(color) ?? UIColor.label,
          linkColor: resolvedLinkColor,
          fontFamily: fontFamily,
          monoFontFamily: monoFontFamily
        )
      )
      updateTextContainerSize()
    }
    if needsInsetUpdate {
      needsInsetUpdate = false
      textView.textContainerInset = UIEdgeInsets(
        top: CGFloat(contentInset.top),
        left: CGFloat(contentInset.left),
        bottom: CGFloat(contentInset.bottom),
        right: CGFloat(contentInset.right)
      )
      updateTextContainerSize()
    }
    if needsTintUpdate {
      needsTintUpdate = false
      textView.tintColor = MaruSelectableTextColor.parse(selectionColor) ?? UIColor.systemBlue
    }
  }

  private func updateTextContainerSize() {
    let inset = textView.textContainerInset
    let width = bounds.width - inset.left - inset.right
    guard width > 0 else {
      return
    }
    let availableHeight = max(0, bounds.height - inset.top - inset.bottom)
    let container = textView.textContainer
    container.size = CGSize(width: width, height: CGFloat.greatestFiniteMagnitude)
    textView.layoutManager.ensureLayout(for: container)
    let usedHeight = ceil(textView.layoutManager.usedRect(for: container).height)
    container.size = CGSize(width: width, height: max(availableHeight, usedHeight))
  }

  public func textView(
    _ textView: UITextView,
    shouldInteractWith URL: URL,
    in characterRange: NSRange,
    interaction: UITextItemInteraction
  ) -> Bool {
    onLinkPress(["url": URL.absoluteString])
    return false
  }
}

private func runsEqual(_ lhs: [SelectableRunRecord], _ rhs: [SelectableRunRecord]) -> Bool {
  guard lhs.count == rhs.count else {
    return false
  }
  for (left, right) in zip(lhs, rhs) {
    if left.text != right.text ||
      left.bold != right.bold ||
      left.italic != right.italic ||
      left.strikethrough != right.strikethrough ||
      left.monospace != right.monospace ||
      left.color != right.color ||
      left.fontSize != right.fontSize ||
      left.lineHeight != right.lineHeight ||
      left.link != right.link {
      return false
    }
  }
  return true
}
