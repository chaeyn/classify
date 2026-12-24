# Classify design: web pages outside the app

Some Classify pages open in the person's browser, not in the app: the sign-in callback page, the Google gateway's consent, home, and privacy pages, and the project site. The callback and gateway pages follow the app tokens through one generated sheet. The project site has [its own tokens](#project-site).

## Web token sheet

`node scripts/web-tokens.mjs` reads [`tokens.css`](../../apps/desktop/src/renderer/assistant/tokens.css) and writes the same sheet to two files:

- [`apps/web/tokens.css`](../../apps/web/tokens.css), a published copy. The site itself does not link it.
- `packages/sign-in/src/web-tokens.ts`, which exports it as `WEB_TOKENS` for pages built in code.

The sheet holds what a page outside the app needs: the font stacks, the type scale with its line heights, weights, spacing, radius, the hairline, the button size and padding, focus ring sizes, `--dialog-width`, `--column-width`, motion, and the neutral, success, danger, accent-blue, text, and border colours. The light theme is the default and the dark theme comes from `prefers-color-scheme: dark`. Every `var()` is resolved to its value, so the sheet stands alone. Names are the app's names.

Change a value in `tokens.css`, then run the script. `scripts/web-tokens.test.mjs` fails when either committed copy differs from the generator, and when a listed token is missing from `tokens.css`. A page needs a token the sheet lacks: add its name to the script's list, not a value to the page.

## Pages built in code

`packages/sign-in/src/web-page.ts` builds every page that Classify serves from code. `webPage` writes the document: `lang`, the viewport, the escaped title, and one inline `<style>` with the token sheet followed by the shared parts. A page loads no font, stylesheet, image, or script from anywhere. The face is Geist when it is installed and the system sans otherwise. Hangul falls through to the system's Korean face, and `lang="ko"` adds `--tracking-hangul-extra`.

Shared parts:

| Part | Look |
| --- | --- |
| Card (`.card`) | Centred, at most `--dialog-width` (420 px) wide with a `--space-4` gutter, `--bg-elevated` on `--bg-chrome`, a `--border-secondary-translucent` hairline, `--radius-card`. `.card.wide` is at most `--column-width` for long text. It grows past the window and the page scrolls. |
| Status mark (`.mark`) | A 40 px circle. Ok: a white check on `--bg-success-primary`. Failed: a white `!` on `--bg-danger-primary`. Received: an arrow in `--text-primary` on `--bg-secondary-active`. Hidden from assistive tech; the title says the state. |
| Title and text | `h1` at `--font-size-xl` semibold in `--text-primary`. Paragraphs in `--text-secondary`. Long words wrap. |
| Primary button (`.button.primary`) | `--bg-primary` with `--text-inverted`, `--bg-primary-hover` on hover. Open Classify and Approve. |
| Secondary button (`.button`) | `--bg-secondary`, a `--border-primary-translucent` hairline, `--text-primary`. Deny. |
| Collapsible detail (`.detail`) | A `<details>` element labelled Details. Open, it shows the text in a `--bg-chrome` box with a hairline, scrolling past 160 px. |
| Link | `--text-primary`, underlined. |

Buttons share `--size-button` height, `--button-pad-y` `--button-pad-x` padding, `--radius-md`, and `--weight-semibold`, like the app's text buttons. A row of buttons ends at the right with the primary button last, and centres in a status card. Keyboard focus paints a button with the neutral `--bg-secondary-active` fill in `--text-primary`, thickens a link's underline, and draws a neutral hairline around the Details summary. Forced colors outline a focused button in `Highlight`. Reduced motion turns off the button's hover transition.

### Sign-in callback page

Every browser sign-in that Classify finishes on a loopback address (ChatGPT and the MCP connectors) ends on one page, built by `callbackPage` in `packages/sign-in/src/callback-page.ts` and served by the sign-in listener, not the app. One status card: the mark, the title, the message, an optional Details disclosure, the Open Classify button, and "You can close this tab."

States: `ok`, `failed`, and `received` (the result did not reach the page within 60 seconds, or the sign-in came from the `classify` CLI, which has no app to open). The app passes the same text it shows on the Models or Connectors card, in the app's language; without it the page picks English or Korean from `Accept-Language`. The Open Classify button links to `classify://sign-in?to=models` or `classify://sign-in?to=connectors`, and the page follows it once by itself. The page sends a strict CSP that allows only its inline style and the one script whose hash it names. Every text the page shows is HTML-escaped, and a return link that is not `maru://` is dropped.

### Google gateway pages

`workers/google-mcp/src/pages.ts` builds the gateway's pages with the same parts ([spec 0046](../specs/0046-google-mcp-gateway.md)).

- **Consent** (`/authorize`): a card titled "Connect Gmail", "Connect Google Calendar", or "Connect Google Drive", which app is asking, what it will be able to do, and how Classify stores the grant. Deny and Approve post `decision` with the transaction to `/authorize`. The page is in Korean when `Accept-Language` prefers Korean and in English otherwise, chosen by the same `pageLanguage` as the callback page. The client name and the transaction are escaped.
- **Home** (`/`) and **Privacy** (`/privacy`): English cards; Privacy uses the wide card.

## Project site

The site at `apps/web` is two static pages, `index.html` in English and `ko.html` in Korean, that share `styles.css` and `app.js`, with no build step. It does not use the app's tokens. The app is neutral so that work stands out; the page has to introduce the product, so it has its own colours, display face, and larger scale. `apps/web/tokens.css` is still generated and tested with the other copy, but the page does not link it.

### Landing tokens

Every landing token is a CSS variable with the `--cl-` prefix in the `:root` block of [`apps/web/styles.css`](../../apps/web/styles.css). The page follows `prefers-color-scheme`: a light theme with bright tints, and a dark theme with a wine hero and deep tints. The dark values sit in one block after `:root`. Rules below the token block use tokens, not colour literals.

| Group | Tokens | Use |
| --- | --- | --- |
| Page | `--cl-page`, `--cl-surface`, `--cl-line` | Near-white lilac, raised panels, hairlines |
| Text | `--cl-ink`, `--cl-ink-soft`, `--cl-ink-faint`, `--cl-link`, `--cl-focus` | `--cl-ink-faint` is only for large text (24 px and up) |
| Hero | `--cl-hero`, `--cl-hero-ink` | The coral panel |
| Routing stage | `--cl-stage`, `--cl-stage-ink`, `--cl-stage-soft` | The sky-blue panel of the routing scene and its text |
| Tints | `--cl-coral`, `--cl-mint`, `--cl-lilac`, `--cl-butter`, with `--cl-card-ink` and `--cl-card-ink-soft` on them | Team cards, the server room, the FAQ shape |
| Actions | `--cl-action`, `--cl-action-hover`, `--cl-action-ink`, `--cl-signal`, `--cl-signal-hover`, `--cl-signal-ink` | Primary buttons; `signal` is for buttons on media and command blocks |
| Media | `--cl-shot`, `--cl-code`, `--cl-code-ink`, `--cl-bubble`, `--cl-tile`, `--cl-tile-ink` | Behind screenshots, command blocks, reply bubbles, app tiles |
| Bots | `--cl-bot-ink`, `--cl-bot-mint`, `--cl-bot-sky`, `--cl-bot-lilac`, `--cl-bot-butter`, `--cl-bot-eye`, `--cl-bot-glint` | Bot drawings |
| Type | `--cl-font-display` (Gabarito), `--cl-font-body` (Geist), `--cl-font-code` (Geist Mono), `--cl-text-xs` to `--cl-text-lg`, `--cl-title-sm` to `--cl-title-statement`, `--cl-leading-*` | Titles scale with the window through `clamp()` |
| Space | `--cl-space-1` to `--cl-space-8`, `--cl-section`, `--cl-gutter`, `--cl-inset`, `--cl-width` | `--cl-section` separates sections, `--cl-inset` is the gap around the hero panel |
| Shape | `--cl-radius-sm` to `--cl-radius-xl`, `--cl-radius-full`, `--cl-shadow-window`, `--cl-shadow-tile` | |
| Motion | `--cl-quick`, `--cl-arrive`, `--cl-settle`, `--cl-draw`, `--cl-stagger`, `--cl-ease`, `--cl-spring` | See [Motion](#motion) |

### Layout

The page's one message is team routing: one post, read once, and only the right bots move. Everything below the routing section supports it and stays short. The page is mobile first, with steps at 40rem and 60rem. In order:

1. Hero: a rounded panel with the header, a headline that says who Classify is, one primary and one secondary action, and a team chat with bots behind its top edge. Below 60rem the links move into a Menu disclosure.
2. Team routing (`#routing`): the largest section. See [Routing section](#routing-section).
3. Facts: four claims a visitor can check, each with a link.
4. Three team cards: several tasks in one message, a memory for each bot, Workers by member.
5. Demo (`#demo`): a video of two team posts. It loads and plays only when asked, and returns to its poster at the end. Clips are 16:9, and the frame narrows so the whole picture fits in the window.
6. Logos in three groups: one tile per entry in `catalog/catalog.json`, model accounts, and Worker agents.
7. Three short cards: Workers, the approval card, routines.
8. Where it runs: a floor plan of what is on the person's machines, with model accounts and connected apps outside the walls, then devices and notes.
9. Install (`#try`): tabs for a Mac, a Linux server, and a request to paste into another AI agent, then four steps. Without JavaScript all three show.
10. Import (`#bring`): what comes along from Claude Code, Codex, and Grok Bot, as in [spec 0041](../specs/0041-agent-history-import.md).
11. Example jobs: vertical tabs, a team job first. Without JavaScript every job shows in a stack.
12. Cost, FAQ, last action, footer.

There is no testimonial section until there are real, approved quotes. It would go between the example jobs and the cost.

### Routing section

The scene explains what the server does. The app shows no routing row, so it is drawn outside any app frame, and app frames hold only captures.

- **Four steps**: the post, the judge model, the five members with a role each, the answer. From 60rem they run left to right with wires between them; below that they stack in the same order.
- **One post**: it fits Research, and Research answers it. The answering bot is the middle row, so its wire runs straight to its answer.
- **Roles**: Answer, Read, and Skip, as in [spec 0083](../specs/0083-team-routing-skip-by-default.md). A skipped bot sleeps. A role is always written, never shown by colour alone.
- **Scroll**: `initScene` sets `--p` from 0 to 1 on each `.flow-step`, and the styles draw the wires, the roles, and the answer from it, so scrolling back runs it backwards. Side by side, `.scene` is tall and its `.stage` sticks in the window while the steps play one after another. A stage taller than the window does not stick. Stacked, each step follows its own place in the window. Step titles stay visible. With reduced motion, in print, or without a script, the diagram is complete.
- **Each bot answers for its own part**, here, in the captures, and in the clip. Use only posts where the app does that: a post that fits one bot, or a post that names several. A post that names nobody and splits across bots still ends in one report from the answerer (spec 0084), so do not show it as separate replies.
- **Two things to try**: naming a bot is a group of radio buttons that works without JavaScript (`:has()`; a browser without it shows all three examples). Correcting the answerer is one button that uses the app's own label. Without JavaScript the corrected state shows.
- **Numbers** appear only in the note under the section, with a link to the benchmark. A test compares them with `docs/benchmarks/team-routing.md`.

The five bots have the same names, shapes, and colours in the scene and in the captures.

### Motion

Motion shows how the product works: the app window settles into the hero and the bots come up behind it, a post goes through the routing scene as the page scrolls, the server's doors open to the other rooms, and cards arrive in reading order. The rules:

- Animate only `transform`, `translate`, `scale`, `rotate`, and `opacity`. Nothing changes layout. The one exception is `--beam`, the angle of the light on the demo frame, which only repaints.
- Headings outside cards, paragraphs, commands, and buttons never start hidden. Section titles wait a little lower and rise word by word, always at full opacity. The first screen moves but does not fade, so the title and the install button are usable at the first paint.
- Nothing repeats forever. Bots blink two or three times when they come into view, then rest. In the hero and the last group their eyes follow a mouse pointer.
- Every rule sits in one `@media screen and (prefers-reduced-motion: no-preference)` block, so with reduced motion, and in print, the page is at rest.

With a mouse, `initPointer` tilts and lights the cards, grows the app tiles near the pointer, and pulls the main buttons a few pixels toward it. A press squashes a hero or closing bot (`initJelly`). These are written for this page; no effect library is loaded.

Content is visible by default. An element with `data-enter` is hidden only by the script, and only after an `IntersectionObserver` has reported that it is below the window (`data-enter="wait"`). When it comes in, the value becomes `in` and the entrance plays once. When its animations have finished it becomes `done`, so a later window resize cannot start them again. Without JavaScript, or when the observer never reports, nothing is hidden. Elements of one list or grid that come in together follow each other by `--cl-stagger`.

Movement tied to scrolling uses CSS view timelines inside `@supports (animation-timeline: view())`: the hero bots duck behind the window, the two lines of the statement slide into line, the demo frame grows to full size, the long feature images catch up with their text, and the FAQ bot leans. A browser without view timelines shows the resting state. The hero uses `overflow: clip`, because `hidden` would make it the scroll container of those timelines.

### Korean page

`ko.html` has the same sections, classes, ids, and media as `index.html`; `scripts/web-site.test.mjs` compares them. The words are written in Korean from the facts of each section, in 해요체, not translated line by line. When a fact changes, change both pages, and write the Korean sentence anew. Names of features and settings follow the Korean app strings, and links go to `docs/ko` where a Korean page exists. Links to English documents say (영어).

The Worker serves only paths with a file extension, so the address is `/ko.html`; it sends `/ko` there. A short script in the head of `index.html` opens the Korean page when the browser's language is Korean. A language picked with a link is kept in `localStorage` as `language` and wins from then on. `ko.html` never redirects, and `index.html` stays put when the visitor comes from `ko.html`, so the two cannot loop even with storage blocked. Without JavaScript `/` is English. Each page links to the other in the header, the phone menu, and the footer, in the other language's own name. Text that `app.js` writes is in its `TEXT` table, by the page's `lang`.

Gabarito and Geist have no Hangul. The Korean page adds Wanted Sans for Hangul only, behind them in the font stacks, so Latin letters and digits keep the same faces. `:root:lang(ko)` sets the stacks, slightly smaller large titles, and looser line heights. `word-break: keep-all` keeps words whole; `.line` marks a sentence of a title that starts its own line.

`fonts/WantedSans-Hangul.woff2` holds only the syllables used in `ko.html` and `app.js`, about 54 KB instead of 1.3 MB. A test fails when a syllable is missing. To rebuild it, download the source font named in [PROVENANCE.md](../PROVENANCE.md) and run:

```sh
grep -ohP '[가-힣]' apps/web/ko.html apps/web/app.js | sort -u | tr -d '\n' > /tmp/hangul.txt
uvx --from 'fonttools[woff]' pyftsubset WantedSansVariable.woff2 --text-file=/tmp/hangul.txt \
  --flavor=woff2 --output-file=apps/web/fonts/WantedSans-Hangul.woff2
```

### Media

Every screen and the clip come from one command, `npm run ui:screenshots`, which builds the app and retakes the English and Korean sets. It needs `ffmpeg`, and on Linux an installed Korean font. `--only team,film` retakes some of them, `--skip-build` uses the last build, and `--out <folder>` writes somewhere else to compare first. `SHOTS` in `scripts/site-screenshots.mjs` lists them; `site: true` publishes a shot to `apps/web/assets/` and `apps/web/assets/ko/` under its own name.

The link preview is `share-card.png`, one per language, drawn by `npm run web:card` at 2400x1260. It is a small version of the hero, not a screen: chat apps show it about 300 px wide, where only the name, the title, and a few large words can be read. `CARDS` in `scripts/share-card.mjs` holds its words. Run it again after the title, the icon, a bot, or the light colours change. Chat apps keep a preview by its URL, so give the file a new name when it must change everywhere.

The dataset is one working day in `scripts/site-screenshots-seed.mjs`, with its words per language in `scripts/site-screenshots-text.mjs`. It has phases: `done`, `routing` (a post is being classified), `working` (three named bots are on it), and `morning` (before the posts, for the clip).

A `.crop` box shows part of a screen: `--zoom` is the image width as a multiple of the box, and `--x` and `--y` are the left and top offsets in percent of the image. Check each crop after a retake, because a layout change in the app moves it. Each site shot is taken in both themes. The page picks `<name>-dark.png` with a `<picture>` source when the system is dark.

The clip is `demo.mp4`, H.264 at 1920x1200 with no sound, and `demo-poster.webp` is its last frame. `demo-dark.mp4` and its poster are the dark pair, which `initDemo` puts in place. Without JavaScript the light clip shows. It loads only after a click. The Worker that serves the site (`workers/install`) answers byte ranges for video, which Safari needs. Deploy that Worker before publishing a page with a video.

Bot drawings are the built-in avatars, inlined once as SVG symbols and coloured with `currentColor`. Marks in `apps/web/assets/marks/` are copies of the app's vendored marks, `p-*.svg` for providers and agents, on white tiles. The page loads one thing from another host: `initStars` asks the GitHub API for the star count. Until it answers, and when it fails, the Star buttons show no number.

The favicon (`favicon-32.png`, `favicon-192.png`), the touch icon (`apple-touch-icon.png`), and the header mark (`brand-mark.png`) are downscaled from the Classify mobile icon, `apps/mobile/assets/icon.png`.
