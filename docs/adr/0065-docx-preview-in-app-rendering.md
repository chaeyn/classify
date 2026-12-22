# 0065. docx-preview renders DOCX documents in the app

- Status: accepted
- Date: 2026-12-23
- Issue: #2428
- Related: spec [0061](../specs/0061-file-pane.md), [ADR 0032](0032-pdfjs-for-in-app-pdf.md)

## Context

The desktop file pane shows HWP, HWPX, DOCX, XLSX, and PPTX files as the text `maru doc text` reads, with a note that layout, images, and formatting are not kept. A DOCX should open as a rendered document like a PDF: pages with their layout, headings, runs, lists, tables, embedded images, headers and footers, and page breaks. A DOCX is a zip of OOXML parts; rendering it means resolving styles, numbering, tables, drawings, and page geometry, which is a large parser and layout engine.

## Decision

Use `docx-preview` 0.4.1 (Apache-2.0, depends on `jszip`) in the desktop renderer. The DOCX pane reads the file bytes through `artifacts:read-bytes` with the 32 MiB office limit and loads `DocxView` as a lazy chunk, so the main renderer bundle does not grow. `docx-preview` parses the package and renders pages into detached DOM hosts inside the view, and the view sanitizes the result before it reaches the visible DOM.

- **Layout and style containment.** Pages are rendered with `breakPages: true`, headers, footers, footnotes, and endnotes. `docx-preview` styles go into a style container inside the DOCX view, and selectors are scoped to `.file-docx-pages` before insertion. Embedded fonts and alt chunks are turned off; CSS `@import`, external `url()`, and `image-set()` are removed. Page and wrapper colors come from the app's design tokens.
- **Security for untrusted files.** Alt chunks are off, so no iframe is created. Before insertion the rendered tree is sanitized: scripts, iframes, objects, embeds, link/meta/base/form elements, event attributes, `javascript:` URLs, remote `img[src]`, and remote CSS URLs are removed; only `data:` and `blob:` sources remain. Document links are intercepted: web links open through `openLinkFromGesture` (a browser pane, or the system browser with Shift, ⌘, or Ctrl), `mailto:` opens outside, `#` targets scroll inside the pane, and every other link does nothing.
- **Zoom and failure.** Like PDF, the page fits the pane width on open and on resize until the person zooms from 25% to 500% with the zoom bar, `⌘`/Ctrl+wheel or pinch, and `⌘+`/`⌘-`/`⌘0`; shortcuts act only on the focused DOCX pane. If a corrupt, encrypted, or unsupported DOCX fails to render, the pane falls back to the existing extracted-text view and shows the error card only if extraction also fails.

## Alternatives

- **Keep extracted text only.** It is cheap and already works, but it loses layout, images, tables, headers, and formatting, which is the point of the issue.
- **Convert DOCX to PDF or images on the server.** It would add a conversion service and a new protocol path, delay opening, and put a document converter in the server for a view the renderer can build from the bytes it already has.
- **Build a renderer from scratch.** Resolving OOXML styles, numbering, tables, drawings, and page flow is a large engine that `docx-preview` already provides as a small, permissively licensed library.

## Consequences

- DOCX files open with layout, images, tables, headers, footers, and page breaks in a lazy chunk; the main bundle and renderer CSP stay unchanged.
- HWP, HWPX, XLSX, and PPTX still open as extracted text with the layout note.
- `docx-preview` adds `jszip` and its small dependencies to the dependency tree and third-party notices.
- Complex DOCX features that `docx-preview` does not support fall back to extracted text when rendering throws.
