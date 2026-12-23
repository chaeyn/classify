import ExpoModulesCore

struct SelectableRunRecord: Record {
  @Field var text: String = ""
  @Field var bold: Bool = false
  @Field var italic: Bool = false
  @Field var strikethrough: Bool = false
  @Field var monospace: Bool = false
  @Field var color: String?
  @Field var fontSize: Double?
  @Field var lineHeight: Double?
  @Field var link: String?
}

struct SelectableInsetRecord: Record {
  @Field var top: Double = 0
  @Field var right: Double = 0
  @Field var bottom: Double = 0
  @Field var left: Double = 0
}

public final class ClassifySelectableTextModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClassifySelectableText")

    View(ClassifySelectableTextView.self) {
      ViewName("ClassifySelectableTextView")
      Events("onLinkPress")

      Prop("runs") { (view, runs: [SelectableRunRecord]) in
        view.runs = runs
      }
      Prop("fontSize") { (view, fontSize: Double?) in
        view.fontSize = fontSize
      }
      Prop("lineHeight") { (view, lineHeight: Double?) in
        view.lineHeight = lineHeight
      }
      Prop("fontWeight") { (view, fontWeight: String?) in
        view.fontWeight = fontWeight
      }
      Prop("textAlign") { (view, textAlign: String?) in
        view.textAlign = textAlign
      }
      Prop("color") { (view, color: String?) in
        view.color = color
      }
      Prop("linkColor") { (view, linkColor: String?) in
        view.linkColor = linkColor
      }
      Prop("selectionColor") { (view, selectionColor: String?) in
        view.selectionColor = selectionColor
      }
      Prop("fontFamily") { (view, fontFamily: String?) in
        view.fontFamily = fontFamily
      }
      Prop("monoFontFamily") { (view, monoFontFamily: String?) in
        view.monoFontFamily = monoFontFamily
      }
      Prop("contentInset", SelectableInsetRecord()) { (view, inset: SelectableInsetRecord) in
        view.contentInset = inset
      }

      OnViewDidUpdateProps { (view: ClassifySelectableTextView) in
        view.rebuild()
      }
    }
  }
}
