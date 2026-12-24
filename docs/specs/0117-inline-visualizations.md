# 0117. Inline HTML visualizations in chat replies

- Status: accepted (with the implementation PRs)
- Date: 2026-12-24
- Issue: [#2477](https://github.com/chaeyn/classify/issues/2477)
- Related: spec [0035](0035-artifacts.md) (artifact pages), spec [0040](0040-documents-and-knowledge.md) (document Mermaid), spec [0036](0036-skill-improvement-loop.md) (skill library), spec [0027](0027-maru-server.md) (media and rendering)

## Problem

Bots explain visually only with Markdown tables or a separate HTML artifact (`classify send --file`), which opens in the artifact pane. A short flow, comparison, timeline, or bar chart is better drawn inside the reply, but nothing supports it:

- There is no built-in `visualize` skill, so bots do not know an inline block format or when to use it.
- Desktop chat Markdown (`apps/desktop/src/renderer/assistant/Markdown.tsx`) renders no inline HTML or SVG; a fenced block with any language is shown as highlighted code.
- Mobile Markdown (`apps/mobile/src/components/Markdown.tsx`) renders an `html` token as plain text and code blocks as monospace text.

## Goal

A bot can put a compact, self-contained HTML visual directly in a chat reply. The desktop and iPhone apps render it inline in the message bubble, matching the app theme and width. Clients that do not know the block keep showing the HTML source as a code block. Long or interactive pages stay artifacts.

## Scope

In:

- Built-in skill `skills/visualize/SKILL.md`, linked into every data directory by `ensureShippedSkills`.
- A short discovery line in `MARU_COMMANDS_TEXT` and a `skill-visualize` bot-turn-eval case.
- Shared pure-TS module for sanitizing and wrapping a `visualize` block (desktop renderer and React Native share it).
- Desktop inline renderer in chat Markdown, with theme variables, auto height, a streaming placeholder, and a code fallback.
- Mobile inline renderer with `react-native-webview`, same sanitization, CSP, theme, and measured height.
- Tests and this spec.

Out:

- Scripts, forms, buttons, inputs, links, or interactivity inside a chat visual. Those are artifact pages.
- Streaming progressive drawing: while the desktop streams the reply, a visual block shows a compact placeholder; it is drawn after the message is final. Mobile messages are final when shown.
- Rendering in document/Notes previews (the document editor's Mermaid and math path is unchanged), the CLI, the landing site, or exporting a PNG.
- Arbitrary raw HTML in Markdown. Only a fenced code block with the `visualize` info string renders.
- Changing server storage or protocol. The message text stays exactly as the bot wrote it.

## Design

### The block

A chat reply contains a standard Markdown fenced code block whose info string is `visualize`:

````markdown
The deploy runs through three gates.

```visualize
<div class="flow">
  <span class="step">Build</span>
  <span class="arrow">→</span>
  <span class="step">Test</span>
  <span class="arrow">→</span>
  <span class="step">Release</span>
</div>
<style>
  .flow { display: flex; gap: 8px; align-items: center; }
  .step { padding: 8px 12px; border: 1px solid var(--viz-border); border-radius: 10px; background: var(--viz-card); }
</style>
```

Then the release is approved.
````

- The info string is compared after trimming, case-insensitive, to exactly `visualize`. Any other language, an indented block, or a block with extra info renders as ordinary code.
- The block body is an HTML fragment plus optional `<style>` and inline `<svg>`. The clients wrap it; bots do not write `<html>`, `<head>`, or `<body>`.
- Whitespace around the body is trimmed. A block over 64 KiB (UTF-8 bytes) or empty after sanitization falls back to the normal code block.
- Message text is never rewritten. Copy, search, Markdown export, CLI transcripts, and old clients keep the fenced source.
- A message may contain more than one `visualize` block; each renders separately.

### Built-in skill

`skills/visualize/SKILL.md` has front matter `name: visualize` and a one-line description, for example `Draw a short HTML diagram, chart, or comparison inline in the chat reply.` The body covers:

- When to use: a flow, hierarchy, timeline, state or step map, comparison, tradeoff grid, progress or bar chart, or a small number layout that is easier at a glance than prose. At most one or two blocks in a reply, with one or two short sentences around them that carry the point without relying on color.
- When not to use: a simple answer, a short list, or a small table that Markdown handles; a long page, interactive calculator, or form (write an HTML file in `artifacts/` and send it with `classify send --file`, spec 0035).
- Output: a fenced `visualize` block with self-contained HTML. Allowed: semantic HTML, inline styles, one or more `<style>` tags, inline `<svg>` shapes, and text. Forbidden: `<script>`, event attributes, `<iframe>`, `<object>`, `<embed>`, forms and inputs, buttons, `<a>` links, `<img>`, `<link>`, `<meta>`, `<base>`, external fonts, external CSS, `@import`, and CSS `url(...)`. No network resources; the page is fully offline.
- Layout: fluid width that works from 280 px (phone) to 720 px (desktop); no fixed overall height, no `position: fixed` or `sticky`, no horizontal overflow, `box-sizing: border-box`, text wraps. Use inherited system fonts and 11-20 px sizes.
- Theme: use `var(--viz-card)`, `var(--viz-card-2)`, `var(--viz-fg)`, `var(--viz-muted)`, `var(--viz-border)`, `var(--viz-accent)`, `var(--viz-good)`, `var(--viz-warn)`, `var(--viz-bad)`, with sensible fallbacks. The wrapper sets the body background transparent and the foreground/font from the app theme. Do not assume light or dark.
- Accessibility: readable contrast, labels next to or inside marks, do not encode meaning only by color, add `role="img"` and an `aria-label` on a meaningful SVG, and keep the prose summary outside the block.
- Size and data: target under 30 KiB per block (hard limit 64 KiB). No secrets, personal data, or host names; the visual is stored in the chat transcript.
- One compact example (flow or bar chart) that follows every rule.

Discovery: `MARU_COMMANDS_TEXT` gets one short sentence next to the existing "Sending something clickable" line: a short visual inside a reply reads `skill:visualize` and puts a `visualize` HTML block in the message, while clickable `.html` files stay artifact sends with `classify send --file`. The text must still pass `estimateTokens("# Classify\n" + MARU_COMMANDS_TEXT) <= 600`; the current margin is about 12 tokens, so trim untested wording in other lines without changing the phrases the tests assert.

The `bot-turn-eval` skill group gains one case, for example prompt `Show the steps of a pull request review as a small visual right in your reply.` expecting `skill("visualize")`. The existing `html` group (write and send an `.html` file) stays unchanged.

### Shared sanitize and wrap module

Add `packages/visualize` (`@chaeyn/classify-visualize`) as a pure-TS workspace package so desktop and mobile use the same code. It has no DOM dependency (parse the HTML fragment with a parser such as `parse5`, or a strict tokenizer) and exports:

- `isVisualizeLanguage(info: string): boolean` and `VISUALIZE_MAX_BYTES = 64 * 1024`.
- `prepareVisualize(body: string, palette: VisualizePalette): { html: string } | { fallback: "empty" | "too-large" }`: checks size and trims, parses the fragment, sanitizes it, and returns the complete wrapper document.
- `buildVisualizeDocument(fragment: string, palette: VisualizePalette, scriptNonce?: string): string` used internally and by tests.

Sanitizer allowlist (drop the element and its contents for script-like elements; unwrap unknown harmless tags to their text where safe):

- Elements: section, header, footer, main, article, div, span, p, br, hr, h1-h6, strong, em, b, i, u, s, small, sub, sup, mark, ul, ol, li, dl, dt, dd, table, caption, thead, tbody, tfoot, tr, th, td, code, pre, figure, figcaption, style, svg, g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath, mask, pattern, marker, symbol, use, title, desc.
- Removed with content: script, iframe, frame, frameset, object, embed, applet, form, input, textarea, select, option, button, link, meta, base, img, picture, source, video, audio, canvas, template, noscript, foreignObject, math, annotation-xml.
- Attributes: allow only static presentation attributes: `class`, `id`, `style`, `width`, `height`, `viewBox`, `preserveAspectRatio`, `xmlns`, `fill`, `fill-opacity`, `fill-rule`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-dasharray`, `stroke-opacity`, `opacity`, `x`, `y`, `x1`, `y1`, `x2`, `y2`, `cx`, `cy`, `r`, `rx`, `ry`, `points`, `d`, `transform`, `dx`, `dy`, `offset`, `stop-color`, `stop-opacity`, `gradientUnits`, `gradientTransform`, `clipPathUnits`, `patternUnits`, `patternTransform`, `markerWidth`, `markerHeight`, `refX`, `refY`, `orient`, `font-size`, `font-weight`, `font-family`, `text-anchor`, `dominant-baseline`, `letter-spacing`, `role`, `aria-label`, `aria-labelledby`, `aria-hidden`, `title`. `href`/`xlink:href` is kept only when it starts with `#` (SVG references within the block). Every `on*` attribute, `srcdoc`, `src`, `srcset`, `action`, `formaction`, `ping`, `target`, `rel`, and `http(s)://` or `javascript:` URLs are dropped. Unknown attributes are dropped.
- `<style>` text and `style` attributes: strip `@import`, `@charset`, `@namespace`, `behavior`, `-moz-binding`, `expression(`, and `url(` (case-insensitive, including escapes). The document CSP is the second barrier.
- Sanitizer output must parse to only allowlisted elements and attributes. Re-serialization escapes text nodes and attribute values.

Wrapper document:

```html
<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'">
<style>/* base reset + palette vars */</style>
</head><body>…sanitized fragment…</body></html>
```

- `palette` is client-owned theme data: `card`, `card2`, `fg`, `muted`, `border`, `accent`, `good`, `warn`, `bad`, `font`, `fontSize`. The builder sets them as `--viz-*` custom properties on `:root` (CSS string values are normalized/quoted by the builder; they never come from the model) and adds the base rule: `*{box-sizing:border-box} html,body{margin:0;padding:0;background:transparent} body{font-family:var(--viz-font);font-size:var(--viz-font-size);line-height:1.45;color:var(--viz-fg);overflow-wrap:anywhere} svg{max-width:100%;height:auto}`.
- Desktop palette comes from the app tokens on the nearest themed container (computed values: `--surface-raised`/`--code-bg` for card, `--surface-2` for card2, `--text`, `--text-muted`, `--border`, `--accent`, `--success`, `--warning`, `--danger`, `--font-sans`, `--font-size-md`), re-read when `data-theme` changes.
- Mobile palette comes from `useTheme()` (`card`, `elevated`, `text`, `textSecondary`, `border`, `accentBlue`, `success`, `warn`, `danger`) with the system font stack and the markdown reading size.
- With `scriptNonce` set, CSP uses `script-src 'nonce-<nonce>'` instead of `script-src 'none'` and the wrapper includes only the client's height script with that nonce. Only mobile passes a nonce; desktop never does.

### Desktop rendering

- Parse in the existing Markdown component pipeline (`Markdown.tsx`), so every chat surface that uses it (thread bubbles, quick chat, briefings, Worker pane, Notes preview) renders the block. Override the `pre`/`code` component: when the fenced code node's language is `visualize`, render `<VisualizeFigure>` instead of `<pre>`.
- `VisualizeFigure` (`apps/desktop/src/renderer/assistant/VisualizeFigure.tsx`) calls `prepareVisualize`; on `fallback`, return the original code block unchanged. Otherwise render a `<figure className="md-visualize">` with an `<iframe>`:
  - `sandbox="allow-same-origin"` exactly; never `allow-scripts`. Same-origin is needed only so the parent can read the document height; with scripts disabled the iframe cannot run code against the parent.
  - `title` from i18n (en `Visualization`, ko `시각화`), `referrerPolicy="no-referrer"`, `srcdoc={html}`.
  - Mount with a small placeholder height (for example 48 px) until load; on the iframe `load` event read `contentDocument.documentElement.scrollHeight` and `contentDocument.body.scrollHeight`, clamp to 24-640 px, and set the iframe height. A `ResizeObserver` on the figure remeasures when the chat column width changes. When content is taller than 640 px the iframe keeps 640 px and scrolls vertically inside itself.
  - `Memo` the component on the block source and palette so streaming/parent re-renders or mention changes do not reload the iframe.
  - Theme change re-reads the palette and rebuilds `srcdoc`.
- Streaming: `StreamingMarkdown` passes a "streaming" option to `markdownComponents`; a `visualize` block drawn while streaming renders a compact placeholder row inside the bubble (same height/minimal styling, i18n `Drawing visualization…`/`시각화 그리는 중…`, no iframe, no code dump). When the message is final, the regular `Markdown` renderer draws the iframe.
- Styling: tokens only; the figure spans the bubble content width, no extra card border around the iframe (the visual draws its own cards with `--viz-*`), small vertical margin, transparent iframe background.
- i18n: add the iframe title and placeholder strings to `apps/desktop/src/shared/i18n/messages/chat.ts` in en and ko.

### Mobile rendering

- Add `react-native-webview` (Expo-compatible version) and `parse5` to `apps/mobile`; this is the reason the mobile change is a separate PR and needs a new app build. The app reads the shared package source from `packages/visualize/src` through `apps/mobile/src/visualize/index.ts`, as it reads the protocol. `metro.config.js` watches that folder and adds `apps/mobile/node_modules` to `nodeModulesPaths` so the shared `parse5` import resolves in the bundle.
- In `apps/mobile/src/components/Markdown.tsx`, a fenced `code` token whose language is `visualize` renders `<VisualizeBlock>` instead of the code block; other languages, indented blocks, extra info, plain code, and text stay as today. Streaming drafts (`DraftRow`) pass `streaming`, so a partial fence stays the code block until the final message arrives. `<VisualizeBlock>` calls the shared `prepareVisualize` with the `useTheme()` palette (`card`, `elevated`, `text`, `textSecondary`, `border`, `accentBlue`, `success`, `warn`, `danger`, system font stack, `type.reading.fontSize`) and a per-mount `expo-crypto` `randomUUID` nonce, passing `scriptNonce` so the wrapper carries a nonce-scoped height script.
- `<VisualizeBlock>` renders a WebView with `source={{ html }}` (no remote URL), `originWhitelist={['about:blank']}`, `javaScriptEnabled` true only because the nonce-scoped measurement script needs it, `domStorageEnabled={false}`, `cacheEnabled={false}`, `allowFileAccess={false}`, `mixedContentMode="never"`, `setSupportMultipleWindows={false}`, `onShouldStartLoadWithRequest`/navigation blocked unless it is `about:blank`, and an `onMessage` handler that accepts only JSON `{ type: "viz-height", height }`, clamps the number to 24-640 px, and ignores anything else. There is no app bridge, no external URL, and no file access.
- Starting height is a compact placeholder (48 px). The injected script (nonce) reports `Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))` on load, on resize, and through a `ResizeObserver`. The WebView background is transparent; when the clamped height is 640 px the WebView scrolls vertically. Theme changes rebuild the document and reset to the placeholder.
- Empty, sanitized-empty, oversized, streaming, and web fallback render the existing code block (`react-native-webview` has no web implementation, so Expo web keeps the code block). i18n strings are not needed inside the WebView; the accessibility label uses the `chat.visualize.title` i18n title. Each block in a message renders separately.
- Desktop and mobile share `packages/visualize`; shared tests live in the package.

### Security rationale

The visual is model output and may reflect untrusted source content. Three independent barriers apply:

1. The shared sanitizer removes scripts, event attributes, forms, links, media, external URLs, and CSS URL loading.
2. The wrapper document carries its own CSP (`default-src 'none'`, inline styles only, no network, no images/fonts, scripts none or a single random nonce for mobile height measurement).
3. Desktop isolates HTML/CSS in an iframe with `sandbox="allow-same-origin"` and no `allow-scripts`; parent CSS/JS cannot be touched, and the parent only reads `scrollHeight`. Mobile isolates it in a WebView with local content, no bridge, disabled file access, no navigation, and a message handler that only accepts a clamped height number.

The desktop renderer never injects the HTML into the app DOM; only the iframe `srcdoc` receives it. Desktop's existing renderer CSP still applies on top of the wrapper CSP.

## Test plan

- `packages/visualize`: allowlisted tags and attributes survive; script, event handler, iframe/object/embed, form/input/button, link/meta/base, img/video/audio, foreignObject, external `href`, `javascript:`, CSS `@import`/`url()`/`expression()` are removed or unwrapped; internal `#id` SVG reference survives; wrapper has the CSP, base CSS, palette variables, nonce variant, and no palette injection from content; empty and 64 KiB+ fall back; malformed HTML does not throw; dark and light palettes both emit valid CSS.
- Desktop: `Markdown` with a `visualize` fence renders `figure.md-visualize iframe` with `sandbox` exactly `allow-same-origin`, a sanitized `srcdoc`, localized `title`, and no `<pre>`; `html` and plain code fences stay code; empty/oversized/invalid blocks stay code; inline code stays code. Figure measures height on load and on width change from a mocked `contentDocument` (clamped at 24/640), rebuilds on theme change, and is not remounted on unrelated re-render. Streaming shows the placeholder and no iframe; the final message renders the iframe. Test that a `script` inside the fence never appears in `srcdoc`.
- Style/bundle: `ui-audit` state for the visualization placeholder if the audit tracks new chat states; the desktop design tests stay green.
- Server: `skills.test.ts` confirms `ensureShippedSkills` exposes `visualize` in a fresh data directory and does not replace a user's own `visualize` folder; `context.test.ts` keeps the 600-token limit and required phrases, and contains the inline-visual steering sentence; `bot-turn-eval` has the `skill-visualize` case and expects `skill:visualize`.
- Mobile: `apps/mobile` typecheck, lint, and `npx expo export --platform ios` pass; `node --test apps/mobile/src/components/visualizeMarkdown.test.ts` covers the language gate (case, extra info, indented, other languages), streaming and empty/oversized/sanitized-empty fallback, multiple blocks with separate nonces, dark and light palette mapping, and the height message parser (clamp, non-number ignored); `messages.test.ts` keeps English and Korean keys equal; a manual check on the iOS simulator opens a reply with a flow and a bar chart in light and dark, scrolls when tall, and does not navigate or load anything external. (Mobile tests run where the app tests run; the shared sanitizer tests are in the package.)
- Manual desktop check (Electron): light and dark, narrow chat column, tall content clamp, copy/search/export keep the source, a reply with two visuals, old message with a raw `<script>` inside a `visualize` fence shows nothing executable and no network request (DevTools blocked request), and the iframe height follows width changes.

## Rollout

1. Server + shared package + skill + desktop renderer in one PR (`Part of #2477`). The skill is linked on the next server start; no protocol or migration change. Bots get the steering line and eval case.
2. Mobile renderer with the WebView dependency in a second PR (`Closes #2477` after both), because it changes native dependencies and needs a new app build. Until the app update ships, phones keep showing the fenced HTML as code.
3. After both land, ask Classify Release for a server update (skill and commands text) and an app beta build to verify on the iPhone.
