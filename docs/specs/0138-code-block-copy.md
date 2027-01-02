# 0138. Copy button on Markdown code blocks

- Status: accepted (with the implementation PR)
- Date: 2027-01-02
- Issue: [#2860](https://github.com/chaeyn/classify/issues/2860)
- Related: spec [0069](0069-selectable-content.md) (selectable content), spec [0117](0117-inline-visualizations.md) (visualize figures), issue [#2860](https://github.com/chaeyn/classify/issues/2860)

## Goal

Give every fenced code block rendered by `Markdown` a copy button so copying a command or snippet does not need a drag selection or the Cmd/Ctrl+A block shortcut. This covers settled messages, worker transcripts, and docs views. The button stays out of the way of code text, padding, the block tab stop, Cmd/Ctrl+A selection, and horizontal scrolling.

## Layout

Each code block renders inside `.md-code-block`, a rounded `--bg-elevated` wrapper with the same hairline as before. The `pre` keeps its `--space-3`/`--space-4` padding and `overflow-x: auto` scrolling, and remains the `tabIndex=0` stop that Cmd/Ctrl+A selects.

- A one-line block puts the button in a right column beside the `pre`, vertically centered. Long lines scroll inside the `pre` column, so the button never covers code text.
- A block of two or more lines puts the button in its own row above the `pre`, aligned to the top-right corner.

Line count comes from the normalized code text with one trailing newline removed. Visualize figures keep their own controls and show no copy button; their code fallback stays without one too.

## Copy behavior

The button copies the code element's text verbatim: no highlight spans, line numbers, or markup, and the trailing newline kept as rendered. On success the icon becomes a check for 1.2 seconds and the copy is announced through the thread's polite status line (`Copied code` / `코드를 복사했어요`) when a `ThreadContext` provides `announce`; outside a thread the announcement is a no-op. A clipboard failure uses the existing `chat.message.copyFailed` toast. The accessible name stays localized and constant (`Copy code` / `코드 복사`) while the button is in the copied state.

Streaming drafts have no copy button, because a partial fence is not the final code. `Markdown` with `streaming`, `StreamingMarkdown`, and a quick-chat draft show no button; the button appears once the reply is stored and rendered normally. The button is a native `button` after the `pre` in tab order, with a visible neutral fill and hairline focus ring, and its check animation and press scale run only under `prefers-reduced-motion: no-preference`.

## Strings

| Key | English | Korean |
| --- | --- | --- |
| `chat.codeBlock.copy` | Copy code | 코드 복사 |
| `chat.codeBlock.copied` | Copied code | 코드를 복사했어요 |

## Test plan

- `Markdown.codeCopy.test.tsx`: a button per block with localized names; highlighted multi-line and one-line payloads with trailing newlines; copied check state, reset, and announcements in English and Korean; no button for streaming Markdown, `StreamingMarkdown`, and visualize figures.
- `codeBlockCopy.layout.test.tsx`: real Electron layout at narrow (360 px) and wide (1280 px) columns checks one-line placement beside and vertically centered, multi-line placement above and top-right, no overlap with code, horizontal scrolling, no column overflow, keyboard Tab reachability, and visible focus.
- `ui-audit` state `chat-code-blocks` (scenario `code-blocks`) renders a settled message with a one-line and a two-line code block in light and dark, English and Korean.
