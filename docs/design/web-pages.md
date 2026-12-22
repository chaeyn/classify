# Maru design: web pages outside the app

Some Maru pages open in the person's browser, not in the app: the sign-in callback page, the Google gateway's consent, home, and privacy pages, and the project site. The callback and gateway pages follow the app tokens through one generated sheet. The project site has [its own tokens](#project-site).

## Web token sheet

`node scripts/web-tokens.mjs` reads [`tokens.css`](../../apps/desktop/src/renderer/assistant/tokens.css) and writes the same sheet to two files:

- [`apps/web/tokens.css`](../../apps/web/tokens.css), a published copy. The site itself does not link it.
- `packages/sign-in/src/web-tokens.ts`, which exports it as `WEB_TOKENS` for pages built in code.

The sheet holds what a page outside the app needs: the font stacks, the type scale with its line heights, weights, spacing, radius, the hairline, the button size and padding, focus ring sizes, `--dialog-width`, `--column-width`, motion, and the neutral, success, danger, accent-blue, text, and border colours. The light theme is the default and the dark theme comes from `prefers-color-scheme: dark`. Every `var()` is resolved to its value, so the sheet stands alone. Names are the app's names.

Change a value in `tokens.css`, then run the script. `scripts/web-tokens.test.mjs` fails when either committed copy differs from the generator, and when a listed token is missing from `tokens.css`. A page needs a token the sheet lacks: add its name to the script's list, not a value to the page.

## Pages built in code

`packages/sign-in/src/web-page.ts` builds every page that Maru serves from code. `webPage` writes the document: `lang`, the viewport, the escaped title, and one inline `<style>` with the token sheet followed by the shared parts. A page loads no font, stylesheet, image, or script from anywhere. The face is Geist when it is installed and the system sans otherwise. Hangul falls through to the system's Korean face, and `lang="ko"` adds `--tracking-hangul-extra`.

Shared parts:

| Part | Look |
| --- | --- |
| Card (`.card`) | Centred, at most `--dialog-width` (420 px) wide with a `--space-4` gutter, `--bg-elevated` on `--bg-chrome`, a `--border-secondary-translucent` hairline, `--radius-card`. `.card.wide` is at most `--column-width` for long text. It grows past the window and the page scrolls. |
| Status mark (`.mark`) | A 40 px circle. Ok: a white check on `--bg-success-primary`. Failed: a white `!` on `--bg-danger-primary`. Received: an arrow in `--text-primary` on `--bg-secondary-active`. Hidden from assistive tech; the title says the state. |
| Title and text | `h1` at `--font-size-xl` semibold in `--text-primary`. Paragraphs in `--text-secondary`. Long words wrap. |
| Primary button (`.button.primary`) | `--bg-primary` with `--text-inverted`, `--bg-primary-hover` on hover. Open Maru and Approve. |
| Secondary button (`.button`) | `--bg-secondary`, a `--border-primary-translucent` hairline, `--text-primary`. Deny. |
| Collapsible detail (`.detail`) | A `<details>` element labelled Details. Open, it shows the text in a `--bg-chrome` box with a hairline, scrolling past 160 px. |
| Link | `--text-primary`, underlined. |

Buttons share `--size-button` height, `--button-pad-y` `--button-pad-x` padding, `--radius-md`, and `--weight-semibold`, like the app's text buttons. A row of buttons ends at the right with the primary button last, and centres in a status card. Keyboard focus paints a button with the neutral `--bg-secondary-active` fill in `--text-primary`, thickens a link's underline, and draws a neutral hairline around the Details summary. Forced colors outline a focused button in `Highlight`. Reduced motion turns off the button's hover transition.

### Sign-in callback page

Every browser sign-in that Maru finishes on a loopback address (ChatGPT and the MCP connectors) ends on one page, built by `callbackPage` in `packages/sign-in/src/callback-page.ts` and served by the sign-in listener, not the app. One status card: the mark, the title, the message, an optional Details disclosure, the Open Maru button, and "You can close this tab."

States: `ok`, `failed`, and `received` (the result did not reach the page within 60 seconds, or the sign-in came from the `maru` CLI, which has no app to open). The app passes the same text it shows on the Models or Connectors card, in the app's language; without it the page picks English or Korean from `Accept-Language`. The Open Maru button links to `maru://sign-in?to=models` or `maru://sign-in?to=connectors`, and the page follows it once by itself. The page sends a strict CSP that allows only its inline style and the one script whose hash it names. Every text the page shows is HTML-escaped, and a return link that is not `maru://` is dropped.

### Google gateway pages

`workers/google-mcp/src/pages.ts` builds the gateway's pages with the same parts ([spec 0046](../specs/0046-google-mcp-gateway.md)).

- **Consent** (`/authorize`): a card titled "Connect Gmail", "Connect Google Calendar", or "Connect Google Drive", which app is asking, what it will be able to do, and how Maru stores the grant. Deny and Approve post `decision` with the transaction to `/authorize`. The page is in Korean when `Accept-Language` prefers Korean and in English otherwise, chosen by the same `pageLanguage` as the callback page. The client name and the transaction are escaped.
- **Home** (`/`) and **Privacy** (`/privacy`): English cards; Privacy uses the wide card.

## Project site

The site at `apps/web` is one static page: `index.html`, `styles.css`, and `app.js`, with no build step. It does not use the app's tokens. The app is neutral so that work stands out; the page has to introduce the product, so it has its own colours, display face, and larger scale. `apps/web/tokens.css` is still generated and tested with the other copy, but the page does not link it.

### Landing tokens

Every landing token is a CSS variable with the `--cl-` prefix in the `:root` block of [`apps/web/styles.css`](../../apps/web/styles.css). Light is the default and `prefers-color-scheme: dark` overrides the colours and shadows. Rules below the token block use tokens, not colour literals.

| Group | Tokens | Use |
| --- | --- | --- |
| Page | `--cl-page`, `--cl-surface`, `--cl-line` | Cool plum-tinted grey, raised panels, hairlines |
| Text | `--cl-ink`, `--cl-ink-soft`, `--cl-ink-faint`, `--cl-link`, `--cl-focus` | `--cl-ink-faint` is only for large text (24 px and up) |
| Hero | `--cl-hero`, `--cl-hero-ink` | The coral panel; deep wine in dark |
| Tints | `--cl-coral`, `--cl-mint`, `--cl-lilac`, `--cl-butter`, with `--cl-card-ink` and `--cl-card-ink-soft` on them | Feature cards, the server room, the FAQ shape |
| Actions | `--cl-action`, `--cl-action-hover`, `--cl-action-ink`, `--cl-signal`, `--cl-signal-hover`, `--cl-signal-ink` | Primary buttons; `signal` is for buttons on dark media and command blocks, and is the same in both themes |
| Media | `--cl-shot`, `--cl-code`, `--cl-code-ink`, `--cl-tile`, `--cl-tile-ink` | Behind screenshots, command blocks, app tiles |
| Bots | `--cl-bot-ink`, `--cl-bot-mint`, `--cl-bot-green`, `--cl-bot-lilac`, `--cl-bot-butter`, `--cl-bot-eye`, `--cl-bot-glint` | Bot drawings |
| Type | `--cl-font-display` (Gabarito), `--cl-font-body` (Geist), `--cl-font-code` (Geist Mono), `--cl-text-xs` to `--cl-text-lg`, `--cl-title-sm` to `--cl-title-statement`, `--cl-leading-*` | Titles scale with the window through `clamp()` |
| Space | `--cl-space-1` to `--cl-space-8`, `--cl-section`, `--cl-gutter`, `--cl-inset`, `--cl-width` | `--cl-section` separates sections, `--cl-inset` is the gap around the hero panel |
| Shape | `--cl-radius-sm` to `--cl-radius-xl`, `--cl-radius-full`, `--cl-shadow-window`, `--cl-shadow-tile` | |
| Motion | `--cl-quick`, `--cl-settle`, `--cl-ease`, `--cl-spring` | Hover changes and the hero bots rising once |

### Layout

The page is mobile first, with steps at 40rem and 60rem. In order:

1. Hero: a rounded panel that holds the header, the title, one primary and one secondary action, and the app window with bots behind its top edge. Below 60rem the links move into a Menu disclosure.
2. Facts: four claims a visitor can check, each with a link.
3. One server: a floor plan of what runs on the person's machines, with model accounts and connected apps outside the walls.
4. Demo: a clip that plays only when asked and returns to its poster at the end or on Stop.
5. Apps: one tile per entry in `catalog/catalog.json`.
6. Features: four tinted cards, each with a crop of a real screen.
7. Install (`#try`): the Mac command, three steps, then the Linux server path.
8. Three longer features: notes, devices, connectors.
9. Example jobs: vertical tabs. Without JavaScript every job shows in a stack.
10. Cost, FAQ, last action, footer.

There is no testimonial section until there are real, approved quotes. It would go between the example jobs and the cost.

### Media

Screens come from `npm run ui:screenshots`, and the clip and its poster from `node scripts/demo-gif.mjs apps/web/assets/demo.webp` after a desktop build. A `.crop` box shows part of a screen: `--zoom` is the image width as a multiple of the box, and `--x` and `--y` are the left and top offsets in percent of the image. Check each crop after a retake, because a layout change in the app moves it. The page shows dark screens in both themes.

The clip is an animated WebP because the Worker that serves the site has no video type and no range requests.

Bot drawings are the built-in avatars, inlined once as SVG symbols and coloured with `currentColor`. They blink; `prefers-reduced-motion: reduce` turns off every animation and transition. App marks in `apps/web/assets/marks/` are copies of the app's vendored marks, on white tiles in both themes. The page loads nothing from another host.

The favicon (`favicon-32.png`, `favicon-192.png`), the touch icon (`apple-touch-icon.png`), and the header mark (`brand-mark.png`) are downscaled from the Classify mobile icon, `apps/mobile/assets/icon.png`.
