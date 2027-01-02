# 0069. Selectable content, unselectable chrome

- Status: accepted (with first implementation)
- Issue: #1541
- Related: [DESIGN.md](../../DESIGN.md), spec [0061](0061-file-pane.md) (file pane)

## Goal

The desktop renderer set no base `cursor` or `user-select`, so Chromium's defaults applied everywhere. Hovering a sidebar row, a settings label or the title bar showed the I-beam, and a drag selected UI text. About thirty one-off `cursor: default` and `user-select: none` rules patched single components, and each new component started with the I-beam.

Maru is UI first. UI text uses the default cursor and cannot be selected. Content text opts in: messages, Markdown, code, transcripts, file text, editors and inputs keep the I-beam and can be selected and copied.

## User stories

- I drag across the sidebar and nothing highlights. The cursor stays an arrow over bot names, headers and settings labels.
- I select part of a bot reply, including a code block, and copy it.
- I select text in a PDF, a plain text file, a JSON file or a CSV table in the file pane and copy it.
- I type in the composer, a settings field or a document, and select my own text.
- I copy an error message or an ID that Maru shows me.

## Design

One rule set in `apps/desktop/src/renderer/src/styles.css`:

1. `body` sets `cursor: default` and `user-select: none`. Both inherit, so every window root and every Radix portal gets them.
2. One `:where(...)` list sets `cursor: auto` and `user-select: text` on content. `auto` shows the I-beam over text and the arrow over empty space and buttons. Links keep the browser's pointer. `:where` has no specificity, so a component rule (a disabled state, a `user-select: all` ID, an unselectable placeholder) still wins.

The opt-in list:

| Content | Selector |
| --- | --- |
| Message bubbles (user, bot, Worker transcript, streaming) | `.bubble` |
| Quick chat replies | `.quick-chat-bubble` |
| Markdown bodies (messages, notes, memory, SOUL) and their fallbacks | `.markdown`, `.plain-text` |
| Code anywhere, including code blocks, paths and commands | `pre`, `code` |
| Work trace and tool output | `.work-body-content` |
| Failed turn row title, model line and error detail | `.run-error-title`, `.run-error-model`, `.run-error-detail` |
| Draft card body and table values | `.draft-card-body`, `.draft-card-table td` |
| SOUL text and SOUL diff | `.bot-info-soul`, `.soul-diff-body` |
| Memory and note previews | `.memory-preview`, `.notes-preview` |
| File pane text: PDF text layer, JSON and office text, CSV tables | `.pdfViewer`, `.file-json`, `.file-table-wrap` |
| Editors (documents, notes, memory, plain text files) | `.cm-editor` |
| Inputs | `input`, `textarea`, `[contenteditable]` except `contenteditable="false"` |
| Error messages | `[role="alert"]` |

The terminal draws on a canvas and handles its own selection. Artifact pages run in their own web view and keep that document's defaults.

The one-off rules that only repeated the new default are removed. Rules that undo a `cursor: pointer` on a disabled control stay, because the control's own rule would otherwise win.

## Test plan

- `npm run ui:audit` adds the machine finding `selectable-chrome` to every shot. It reads the opt-in list from the loaded stylesheet and flags visible UI text outside it whose computed `user-select` is not `none` or whose cursor is `text`.
- Three ui:audit states select text the way the selection API does and fail the state when the result is wrong:
  - `selection-chat`: a bot message and a code block can be selected, the composer's typed draft is selectable, a sidebar bot name, the title bar and a day stamp cannot, and Select All from inside a message takes message text but no sidebar name.
  - `selection-file-pdf`: the PDF text layer can be selected, the file pane title cannot.
  - `selection-file-text`: a plain text file line can be selected, the file pane title cannot.
- `threadSelection.layout.test.ts` drags over a failed turn row's title, model line, error detail and across attempts in Electron, and checks that the icons, chevron and Retry stay unselectable, a drag does not toggle the row, and click and Enter/Space still do.

## Open questions

- Select All (Cmd+A) outside an input selects every selectable text in the window, which is all visible content and no UI text. It does not stop at one message or pane. Chromium has no `user-select: contain`, so scoping it would need a key handler per region.
- Quoted replies inside the composer and above a bubble are buttons that jump to the original, so they stay UI text.
