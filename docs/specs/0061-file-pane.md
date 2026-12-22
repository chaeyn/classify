# 0061. Files open in a Maru pane, PDF first

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: #1460, #1465 (office text, audio and video, Library, auto-open, PDF links and printing)
- Related: [ADR 0032](../adr/0032-pdfjs-for-in-app-pdf.md), spec [0051](0051-large-attachments.md) (large attachments), #654 (Markdown and SVG artifacts)

## Goal

A file in chat that is not an image, Markdown, HTML, or SVG opens in the operating system today, so a PDF a bot sends with `maru send --file` leaves the app. Such a file opens in a side pane inside Maru instead. PDF came first: pages, zoom, and search in the document. The follow-up (#1465) adds office files as extracted text, audio and video, the Library dialog, opening a just-sent file by itself, and PDF links and printing.

## User stories

- A bot sends `quarterly-report.pdf`. I click the chip, and the PDF opens in a pane beside the chat. I page through it, zoom with the trackpad, and find "revenue" on page 4.
- A bot sends `run.log`, `config.yaml`, or `script.py`. It opens as read-only text with line numbers and syntax colors, and I can copy it.
- A bot sends `orders.csv`. It opens as a table with a sticky header.
- A bot sends `site-backup.zip`. The pane shows a file card with its name, type, and size, and one button opens it in the default app.
- From any of these panes, Save as… and Open in default app are one click away.
- A bot sends `notice.hwp` or `budget.xlsx`. The pane shows the text Maru reads from it, with a note that the layout is not kept, and I can copy it.
- A bot sends `plan.docx`. The pane renders its pages with their layout, images, tables, and page breaks like a PDF, and I can copy its text.
- A bot sends `standup.m4a` or `screen.mp4`. It plays in the pane with the usual controls.
- I open the conversation's Library and pick last week's PDF. It opens in the same pane as the chip in the chat would.
- A bot runs `maru send --file report.pdf` while I watch its chat. The PDF opens beside the chat without a click.
- In a PDF, I click a link to a web page and it opens like a link in chat; I print the PDF from the pane.

## Scope / non-goals

| In (first PR, #1460) | In (follow-up, #1465) | Later |
| --- | --- | --- |
| PDF with pages, page count, zoom (buttons, `⌘+`/`⌘-`/`⌘0`, pinch and `⌘`/Ctrl+wheel), find with match count | PDF links (web, `mailto:`, inside the document) and printing | PDF forms, outline, thumbnails |
| Plain text and code, read-only CodeMirror, syntax by file name | HWP/HWPX/XLSX/PPTX as the text `maru doc text` reads, with a layout note; DOCX rendered as pages (ADR 0065) | Editing; HWP/HWPX/XLSX/PPTX layout |
| CSV and TSV as a table (first 1,000 rows) | | Sorting and filtering |
| JSON pretty-printed (invalid JSON shown as text) | | A tree view |
| Unknown types and files above the preview limit: the file card | Audio and video with native controls; images (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO) | Streaming playback of files above 256 MiB |
| Toolbar: name, kind, size, Copy text (text kinds), Save as…, Open in default app | Copy text for office files, including rendered DOCX | Show in Finder (only local files have a path) |
| Chat attachments sent through Maru Server | The Library dialog, and opening a file a bot sends now by itself | Bot work files in the bot info Library tab (they are memory files, not media) |

## Design

### Which files open in the pane

A chat attachment whose ref is Maru Server media (`media://<64 hex>`) and that is not an image or an artifact (HTML, Markdown, SVG) opens in the pane. Images keep the lightbox and artifacts keep their own pane. A file known only by a local path keeps opening in the default app, since the pane serves only the media store.

`filePreviewKindOf` in `shared/file-preview.ts` picks the view from the MIME type and the file name: `pdf`, `csv` (CSV, TSV), `json`, `office` (HWP, HWPX, DOCX, XLSX, PPTX), `text` (`text/*`, common code and config extensions), `image`, `video`, `audio`, or `none`. A known extension wins over the MIME type (`main.ts` sent as `video/mp2t` is text). Older `.doc`, `.xls`, and `.ppt` files and HEIC images are `none`. Above 64 MiB for a PDF or an image, 32 MiB for an office file, 256 MiB for audio or video, or 5 MiB for the text kinds, the pane shows the file card instead.

### Pane

The pane is an artifact pane with the ref `attachment:<media id>?name=…&type=…&size=…`, so it is restored with the layout and its tab shows the file name. Opening the same media id again focuses the open pane. An older app that does not know the ref shows its "document missing" line.

The renderer asks main for the bytes with `artifacts:read-bytes(mediaId, maxBytes)`. Main accepts only a 64-hex media id from the app window (not from a webview), resolves it through the media store cache (the same path as `maru-artifact://`), checks the size on disk before reading, and caps `maxBytes` at 256 MiB (the audio and video limit). The renderer never gets a path or a URL, and no remote URL is ever loaded. DOCX files use the same byte path and the 32 MiB office limit.

### PDF

PDF.js (`pdfjs-dist`, [ADR 0032](../adr/0032-pdfjs-for-in-app-pdf.md)) renders the pages in the renderer with its page viewer, text layer, and find controller. Its worker is bundled as a module worker from the app's own files, so the renderer CSP (`script-src 'self'`) is unchanged. CMaps (needed for Korean, Japanese, and Chinese PDFs), the standard fonts, and the JPEG 2000 and JBIG2 decoders are bundled as lazily loaded chunks and handed to PDF.js through its `BinaryDataFactory`, so nothing is fetched at run time.

PDF scripts never run: PDF.js runs document JavaScript only through its scripting sandbox, which the pane does not load, and `isEvalSupported` is off. The annotation layer is off, so links and forms are not live; XFA is off.

Zoom fits the page width when the pane opens and when it resizes, until the person zooms. The range is 25% to 500%.

### Office files

The renderer asks main for the text with `artifacts:read-doc-text(mediaId)`, with the same checks as `read-bytes` and a 32 MiB limit checked on disk before reading. Main runs the server's own extractor (`apps/server/src/doc-text`, the code behind `maru doc text`) on the cached file, in a worker thread (`main/docTextWorker.ts`, built as its own entry beside the main bundle and started by `main/docTextRunner.ts`). Each request gets a fresh worker that ends after its reply. So the text is the same as a bot gets from `maru doc text`, it needs no new protocol method, and it works with an older server: the desktop already downloads the file into its media cache. The extractor is pure TypeScript on `node:zlib`. Parsing a large file takes seconds (about 4 s for a 7 MB spreadsheet of 200,000 rows), and the main thread serves every window, IPC reply, and terminal, so the parse does not run there (issue #1476, numbers in [docs/perf/2026-12.md](../perf/2026-12.md)). The limit stays lower than the server's 100 MB because the text still crosses to the renderer in one IPC reply. HWP, HWPX, XLSX, and PPTX show the text read-only with lines wrapped and a note that layout, images, and formatting are not kept. An extractor error (an encrypted HWP, a zip that is not an office file) is shown on the file card.

### DOCX

A DOCX target (a `.docx` name or the Word MIME type) reads the bytes with `artifacts:read-bytes` and the 32 MiB office limit instead of asking for extracted text. `DocxView` is a lazy chunk that renders the bytes with `docx-preview` ([ADR 0065](../adr/0065-docx-preview-in-app-rendering.md)): pages with their layout, headings, runs, lists, tables, embedded images, headers and footers, and page breaks, with selectable text. Pages sit centred on `--bg-secondary`, each on `--bg-luminous` with `--shadow-card` and a `--space-3` gap. The page fits the pane width on open and on resize until the person zooms, from 25% to 500%, with a second toolbar bar under the file bar (zoom out, the percentage button to fit the width again, zoom in), `⌘`/Ctrl+wheel and trackpad pinch, and `⌘+`/`⌘-`/`⌘0`; shortcuts act only on the focused DOCX pane. Copy text copies the rendered document text, while Save as…, Open in default app, and the file metadata stay the same.

The document is untrusted. Alt chunks are off and embedded fonts are ignored. Before the rendered tree enters the visible DOM, scripts, iframes, objects, embeds, link/meta/base/form elements, `on*` attributes, `javascript:` URLs, remote `img` sources, and CSS `@import`, `url()`, and `image-set()` sources other than `data:` and `blob:` are removed. `docx-preview` styles go into a style container inside the view and every selector is scoped to the DOCX pages container, so document styles do not restyle the app. Document links are intercepted: a web link opens through the chat link path (a browser pane; Shift, `⌘`, or Ctrl opens the system browser), a `mailto:` link opens outside, a `#` target scrolls inside the pane, and every other link does nothing. If rendering fails (a corrupt, encrypted, or unsupported DOCX), the pane falls back to the extracted-text view with its layout note; the file card appears only if extraction also fails.

### Images, audio, and video

The renderer reads the bytes with `read-bytes`, wraps them in a `Blob` with the file's MIME type, and plays it through `URL.createObjectURL`: `<img>`, or `<audio controls>`/`<video controls>`. The URL is revoked when the view closes. Images were already allowed from `blob:`. For audio and video the renderer CSP gains one directive, `media-src blob:`. A `blob:` URL can only point at bytes the renderer itself holds, so this adds no network source and no way to load a path; `default-src`, `script-src`, and `connect-src` are unchanged. If the element reports an error (a codec Chromium does not play), the pane shows the file card.

### Library and files sent now

The Library dialog (conversation menu) turns each row into a button that closes the dialog and opens the attachment like the chat does: documents open their document tab, HTML, Markdown, and SVG artifacts open their artifact pane, other Maru Server media opens the file pane, a local file opens in the default app, and an `http(s)` file opens in the browser.

`useFreshFileOpener` watches the assistant store in the main window. When the open conversation's transcript gains a new assistant message whose timestamp is within two minutes of now, each of its Maru Server files that has a pane view (not an image, artifact, document, or file card) opens in the pane, as `maru send --file` does when a bot sends a file mid-turn. It does nothing while the window is hidden, for history, older pages, a conversation switch, or the person's own uploads.

### PDF links and printing

The annotation layer is on in `ENABLE` mode, which draws links but no live form fields. Main does not let the window navigate, and the pane does not rely on that: a click on an annotation link with an `#` destination goes to PDF.js's link service, which scrolls inside the document; any other link is stopped, then a web link opens like a link in chat (a browser pane; ⌘-click, Ctrl-click on Linux and Windows, or Shift opens the system browser), a `mailto:` link opens in the system, and anything else (`javascript:`, `file:`, app schemes) does nothing.

Print renders each page with PDF.js at 150 dpi to a canvas, turns it into a PNG `blob:` image, and puts the images into a print-only container. A print stylesheet hides the rest of the app, an `@page` rule sizes the sheet to the first page, and `window.print()` opens the system dialog. The container and the URLs are removed after printing.

### Text, table, JSON, and the file card

Text and JSON use a read-only CodeMirror view with line numbers, the language from `@codemirror/language-data` by file name, and CodeMirror's own find panel (`⌘F`). CSV parsing follows RFC 4180 quoting; the tab is the delimiter for `.tsv` files or when the first line has more tabs than commas.

### Fake mode

With `?fake=1`, the pane reads fixed bytes from `renderer/artifacts/files/fixtures.ts` (a generated two-page PDF with a web link, a TypeScript file, a CSV, a JSON file, a generated two-page DOCX with a heading, bold run, table, embedded image, header, footer, page break, and link, a generated BMP, a generated WAV tone, a one-second WebM made with ffmpeg for this fixture, and a ZIP with no bytes), and `window.__maruDocuments.openFile(kind)` opens one. The fake chief chat also has the DOCX as an attachment, so the Library can open it. `npm run ui:audit` has `file-pane-pdf`, `file-pane-pdf-find`, `file-pane-text`, `file-pane-csv`, `file-pane-json`, `file-pane-unknown`, `file-pane-office`, `file-pane-image`, `file-pane-audio`, `file-pane-video`, and `file-pane-from-library`.

## Security & approvals

- Bytes and office text come only from the media store by media id; both IPCs refuse other ids and other senders, and check the size before reading.
- The renderer sandbox is unchanged. The CSP gains only `media-src blob:` for audio and video made from those bytes; no network or file source is added. PDF.js runs in the app's own worker; it gets bytes, not URLs.
- No PDF JavaScript or forms. PDF links never navigate the window: only web and `mailto:` links leave the document, through the same paths as chat links. Opening in the default app and saving go through the existing `local-files` IPC.
- The office extractor parses untrusted files in a worker thread of the main process. It is the code the server already runs on the same files, it allocates within the 32 MiB input limit, and its errors are caught and shown as text. A worker that crashes or stops without a reply becomes a read error on the file card.
- DOCX rendering parses untrusted bytes in the renderer with `docx-preview` into detached hosts and sanitizes the result before insertion. Alt chunks and embedded fonts are off, document styles are scoped to the view, and remote URLs are removed from elements and CSS. Links never navigate the window or load the network by themselves. The CSP is unchanged: `img-src` already allows `data:` and `blob:`.

## Test plan

- `shared/file-preview.test.ts`: kind by MIME and name (office, image, audio, video), size limits, ref round trip, refusing anything but a media id.
- `main/artifactIpc.test.ts`: `read-bytes` returns bytes, refuses a file above the limit before reading it, refuses other ids and webviews, passes on media store errors; `read-doc-text` returns the server extractor's text for the DOCX fixture, explains an unreadable file, refuses a file above 32 MiB before reading, and refuses other ids and webviews. `main/docTextRunner.test.ts`: the worker gets its own copy of the bytes, the reply carries the text or the extractor's reason, and a crash or an early exit rejects.
- `renderer/artifacts/files/FilePane.test.tsx`: text, table, JSON, office text with its note and an empty or failed extraction, DOCX rendered view with heading, bold, and table text, Copy text, fallback to extracted text and the error card when both fail, audio and video from a revoked `blob:` URL and the card when playback fails, image, file card, too large, read error, toolbar actions.
- `renderer/artifacts/files/DocxView.test.tsx`: headings, bold runs, tables, and embedded images; headers, footers, and page breaks; sanitizer removal of scripts, frames, event handlers, remote images and CSS; style scoping; alt chunks and `javascript:` links dropped; web, mail, and anchor links; fit width, resize, zoom, and focused-pane shortcuts.
- `renderer/artifacts/files/freshFiles.test.ts`: a file sent now opens; history, own uploads, old messages, cards, artifacts, and other conversations do not.
- `renderer/artifacts/files/PdfView.test.tsx` and `pdfjs.test.ts`: zoom buttons, Cmd+ shortcuts, and pinch bursts accumulate to the target scale and update the percent label; shortcuts only act on the focused PDF pane; zoom stays within 25% to 500%; fit width resets; resizing keeps a zoomed scale and only follows the width while fitted.
- `renderer/artifacts/files/pdfLinks.test.ts` and `pdfPrint.test.ts`: which links leave the document; printing shows only the pages and cleans up, also after an error.
- `renderer/assistant/ChatLibraryMenu.test.tsx` and `openAttachment.test.ts`: a Library row opens the pane like a chat attachment.
- `renderer-csp.test.ts`: `media-src` is only `blob:`, `script-src` and `default-src` are unchanged.
- `renderer/assistant/Attachments.test.tsx`: a server PDF opens a pane instead of the default app.
- `npm run ui:audit --only file-pane-…` in light and dark: the PDF renders its text layer, zooms from Cmd+ and pinch bursts, keeps the visible text on screen, and finds matches; the DOCX renders its pages and table, and image, audio, video, and the Library path render.

## Open questions

- Office files are read on the desktop with the server's extractor instead of a new protocol method. If a later change needs text the desktop cannot compute (OCR, a server-side cache), that becomes a protocol feature under spec 0048.
- Audio and video above 256 MiB show the file card. Streaming them by range from the media cache would need a privileged app scheme in `media-src`; that waits until someone needs it.
- Extracting a large office file used to block the main process. It now runs in a worker thread; starting the worker adds about 30 ms to a small file (`npm run bench:doc-text`).
