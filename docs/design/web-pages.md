# Maru design: web pages outside the app

Some Maru pages open in the person's browser, not in the app: the sign-in callback page, the Google gateway's consent, home, and privacy pages, and the project site. The pages built in code follow the app tokens through one generated sheet. The project site has its own tokens.

## Web token sheet

`node scripts/web-tokens.mjs` reads [`tokens.css`](../../apps/desktop/src/renderer/assistant/tokens.css) and writes one sheet to `packages/sign-in/src/web-tokens.ts`, which exports it as `WEB_TOKENS` for pages built in code. The project site does not use it; see [Project site](#project-site).

The sheet holds what a page outside the app needs: the font stacks, the type scale with its line heights, weights, spacing, radius, the hairline, the button size and padding, focus ring sizes, `--dialog-width`, `--column-width`, motion, and the neutral, success, danger, accent-blue, text, and border colours. The light theme is the default and the dark theme comes from `prefers-color-scheme: dark`. Every `var()` is resolved to its value, so the sheet stands alone. Names are the app's names.

Change a value in `tokens.css`, then run the script. `scripts/web-tokens.test.mjs` fails when the committed copy differs from the generator, and when a listed token is missing from `tokens.css`. A page needs a token the sheet lacks: add its name to the script's list, not a value to the page.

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

The site at `apps/web` has its own look. It introduces the bots, so it uses their shapes and one flat colour per example bot, and it takes no colour or type token from the app.

- **Tokens** are the custom properties at the top of `apps/web/styles.css`. `--bot-chief`, `--bot-research`, `--bot-dev`, `--bot-ops`, and `--bot-design` fill panels, and text on them is always `--on-bot`. `--paper`, `--mist`, `--ink`, `--ink-soft`, and `--rule` follow the light or dark theme. `--stage` is the dark panel, and `--code` is behind commands.
- **Type** is Gabarito for headings and names, Geist for text, and Geist Mono for commands. All three are bundled in `apps/web/fonts/`.
- **Bots** are the built-in avatar shapes, inlined once as SVG symbols and coloured with `--c` and `--eye`. In the hero, choosing a bot changes the panel colour and the line it says.
- **Motion** is the bots standing up on load, blinking, and looking at the pointer. `prefers-reduced-motion` turns all of it off. The demo recording plays only after a click.
- **Screenshots** come from `npm run ui:screenshots`, which crops and writes the WebP files in `apps/web/assets/`. `npm run readme:gif` writes `demo.webp`. Do not edit them by hand.
- **Copy** states what the README and the user docs state. No testimonial, customer logo, or usage number goes on the page without a source.

The favicon (`favicon-32.png`, `favicon-192.png`), the touch icon (`apple-touch-icon.png`), and the header mark (`brand-mark.png`) are downscaled from the Classify mobile icon, `apps/mobile/assets/icon.png`.
