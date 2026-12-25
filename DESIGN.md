# Classify design

This file and the area files it lists are the single source of truth for how the Classify desktop panel looks and behaves.
[`tokens.css`](apps/desktop/src/renderer/assistant/tokens.css) implements the design tokens in `docs/design/tokens*.md`, and
[`design.test.ts`](apps/desktop/src/design.test.ts) fails when the two disagree or when a text color drops below the contrast target.
Change the token files and `tokens.css` in the same commit.

Read this index, then open only the area file you need. Each file stays under 48 KiB; `design.test.ts`
enforces that and checks that this index lists every area file. A new area gets its own file and a line here.

- [`docs/design/tokens.md`](docs/design/tokens.md): Token rules, contrast, type, copy, spacing, radius, motion, avatar palette.
- [`docs/design/tokens-theme-colours.md`](docs/design/tokens-theme-colours.md): Every dark and light color token, with its `tokens.css` value.
- [`docs/design/tokens-shared.md`](docs/design/tokens-shared.md): Tokens shared by both themes.
- [`docs/design/layout.md`](docs/design/layout.md): Window layout, panes, pane keyboard, documents, notes.
- [`docs/design/components-chat-messages.md`](docs/design/components-chat-messages.md): Message bubble, attachments, toolbar, mentions, reactions, thread rendering, briefing and routine lines.
- [`docs/design/components-chat-team.md`](docs/design/components-chat-team.md): Team chat: bot exchange, hand-off card, team answer and routing lines, team routing menu, team plan card, team memory line.
- [`docs/design/components-chat-find.md`](docs/design/components-chat-find.md): In-thread find bar, match highlights, recent-window search and older messages.
- [`docs/design/components-chat-work.md`](docs/design/components-chat-work.md): Failed turns, work trace, tool steps, subagents, queue, worker dock, composer controls, usage ring, notifications.
- [`docs/design/components-bots-dialogs.md`](docs/design/components-bots-dialogs.md): Title bar, bot avatars, New and Edit bot, routine dialogs, toast, menu, dialog, tabs, buttons, fields, pills.
- [`docs/design/components-settings-terminals.md`](docs/design/components-settings-terminals.md): Approvals, connection form, Get started, settings screens, terminals, workspaces, devices, import, connect apps.
- [`docs/design/components-cards-panes.md`](docs/design/components-cards-panes.md): Cards, M2 panes and tabs, browser and artifact panes, status line, subscription, empty state, usage, model menu, update notice.
- [`docs/design/home.md`](docs/design/home.md): Desktop Home view: shell entry, grid, hero composer, status, todos, approvals, usage, and devices cards.
- [`docs/design/web-pages.md`](docs/design/web-pages.md): Web pages outside the app: the generated web token sheet, the sign-in callback page, Google gateway pages, and the project site.

## Principles

- **Grok-style layout, Codex polish.** Agents on the left and a center workspace. Live work opens in the conversation. In M1 the center is one conversation column. From M2 it is tiled panes, and the chat is one pane among terminals, runs, and a browser ([spec 0013](docs/specs/0013-m2-workspace-shell.md)). Details stay quiet until you need them.
- **Dark first.** Dark is the default theme. Light is a full peer that follows the same tokens.
- **One accent.** The accent marks the send button and progress, plus links and the NEW divider through `--accent-text`. Selection is neutral (`--selected`). Page surfaces are solid near-black steps in the dark theme and solid neutrals in the light theme. Hover, borders, and quiet fills are the ink colour at a fixed opacity. Status colors only mean status. The composer’s UltraClassify effort uses a semibold accent gradient in the menu and selected pill. The gradient adjusts lightness for the theme and keeps plain text in forced colors. The accent follows the selected bot’s avatar colour in a one-bot conversation. With no bot in view, and on the team screen itself, it is neutral: black in light theme and white in dark theme. In a team chat each bot’s bubbles, speaker name, activity row and work trace set `--accent` locally to that bot’s colour (`data-bot-accent`). Links are underlined so they do not rely on colour alone.
- **Own components on Radix Primitives.** Radix supplies behavior: focus management, keyboard support, and ARIA. Classify's own CSS supplies every pixel. No component library styles ship.
- **Text selection.** Drag-selected text uses a translucent tint of the active accent (`--text-selection-fill`). Selected controls use the neutral `--selected` fill.
- **Cursor and selectable text.** UI text uses the default cursor and is not selectable; content text (messages, files, transcripts, editors) is. `body` sets `cursor: default` and `user-select: none`, and one `:where(...)` list in `src/styles.css` opts content and inputs back in ([spec 0069](docs/specs/0069-selectable-content.md)). Add a new content surface to that list, not a one-off rule. `npm run ui:audit` reports UI text that is still selectable as `selectable-chrome`.
- **Process is muted, content is clear.** Traces, timestamps, and meta lines use muted text. Replies and the user's words use full contrast.
- **Labels are sentence case; no `text-transform: uppercase`.** Keep caps only for keyboard key names, shortcut glyphs, acronyms (CI, PR, SSH, API, URL), and code.
- **Everything running is visible and steerable.** Chat runs, subagents, background runs, and **Workers** (local agents, cloud agents, CI/PR waits) show inline in the conversation and open a Worker pane with kind-aware controls ([PRODUCT.md](docs/PRODUCT.md) §4.9, [spec 0021](docs/specs/0021-orchestrated-jobs.md)). A Worker transcript that is still being written shows the same growing assistant bubble as a bot reply, then replaces it with the stored row.
- **One header per speaker run.** In a team chat, consecutive bubbles from the same bot within 5 minutes show the avatar and name once, on the first bubble. Later bubbles in the run sit closer together and keep the name for screen readers only. Any other row, a different speaker, or a longer gap starts a new run. A bot message that is only files (`classify send --file` with no text, or a caption that only repeats the file name) shows the file chips with no caption and no bubble around them; its hover actions sit beside the chips, and consecutive file-only messages from one bot within 5 minutes sit as close as a speaker run, in any chat. The reply a turn writes after its file posts or progress reports shows as a normal message below them, and its streamed bubble is replaced by that stored message.

## Building components

In 1:1 chats, sent messages place the timestamp before a single Copy button and retain the message keyboard shortcuts. Direct reply action icons align with reply text. Both direct toolbars use 11px icons and inset hover backgrounds.

Locally sent messages rise into the thread and settle at full contrast. A failed send puts Retry and Delete icon actions to the left of the user bubble, with the reason beneath it. Connection checks appear beneath the message.

A working bot's pending row uses its animated character avatar (`--size-avatar-xs`, still under reduced motion) and one short shimmering label: "Thinking" ("생각 중"), or the current work step. It draws no typing pill. Its avatar size and position match a message speaker so the answer bubble grows from the same row without a jump.

- Build Classify's own components on Radix Primitives.
- Copying proven MIT or Apache-2.0 code, such as shadcn/ui or Vercel AI Elements, is allowed when it saves work. Record each copy in [`docs/PROVENANCE.md`](docs/PROVENANCE.md) and in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) section (b), and keep its license notice.
- Add a dependency only for a proven part that is hard to build well, such as Markdown parsing or syntax highlighting. [ADR 0004](docs/adr/0004-assistant-panel-renderer-dependencies.md) lists the current ones.
- Interface icons are [Lucide](https://lucide.dev) icons ([ADR 0015](docs/adr/0015-lucide-interface-icons.md)). `apps/desktop/src/renderer/assistant/icons.tsx` gives each one the name the app uses (`sidebar`, `compose`, `filePdf`, …), and `Icon` is the only way a component draws one: 24 by 24 grid, 2 stroke, the current text colour, 16 px unless the caller asks for another size. A new icon is a new mapping there, never a new drawing. The solid stop square keeps its own drawing. Agent and app marks are the vendored SVGs in `apps/desktop/src/renderer/assistant/marks/vendor/`. A custom connector's mark is the `data:` image that Classify Server stored for it (spec [0028](docs/specs/0028-connectors.md)). The app never loads a mark from the network.
- Every value in component CSS comes from a token. A new value becomes a token first.

## Web pages outside the app

The sign-in callback page and the Google gateway pages take their tokens from a sheet generated from `tokens.css`. The project site has its own landing tokens. See [`docs/design/web-pages.md`](docs/design/web-pages.md).

## Accessibility

- Target WCAG 2.2 AA.
- Work disclosure controls emphasize their labels and icons on keyboard focus. Forced colors give them a system-color outline. Routine names and schedule day buttons use a neutral focus fill.
- Every action works from the keyboard. Radix primitives handle focus trapping in dialogs and arrow-key focus in menus, tabs, and radio groups.
- Tooltips (`Hint`) open on pointer hover and on keyboard focus matching `:focus-visible`, not on focus moved programmatically when a dialog opens or after a mouse click.
- Keyboard focus uses a neutral fill on buttons and underlining on links. Other focusable elements use a neutral hairline when they do not have their own cue. Text fields use a neutral field border on `--bg-elevated-hover`. Forced-colors mode gives focused buttons the system highlight.
- Keyboard focus on a message reveals its action toolbar and draws a neutral hairline around image thumbnails. Jumping to a reply quote briefly highlights the bubble and image thumbnails. The roving tab stop alone draws nothing. Stick-to-bottom and draft growth never move DOM focus onto a message.
- `--text-primary` and `--text-secondary` (and the aliases `--text`, `--text-body`, `--text-inactive`, `--text-muted`) reach 4.5:1 on `--bg-pane`, `--bg-chrome`, `--bg-sidebar`, `--bg-elevated`, and `--bg-elevated-hover` in both themes. `--accent-text` with the default accent and `--danger` do too. The design test resolves alpha and checks this. `--text-on-primary` is the text on `--bg-primary` and on `--fill-bubble-user`. `--text-tertiary` reaches 4.5:1 on those dark surfaces. On light surfaces it is the ink `#1c1c1c` at 56% and falls short of 4.5:1, so it is not used for body text. `--text-quaternary` is for placeholders and separators and is not held to 4.5:1. Chat links use `--chat-link-text` to keep the active bot’s hue legible. Other accent links and the NEW divider use `--accent-text`.
- Messages use roving focus: the thread is one tab stop, arrow keys move between messages, and each message toolbar is one more tab stop with arrow keys inside. Message shortcuts are single keys and only act while the message itself has focus, so typing in the composer never triggers them.
- Conversations are `role="log"` with `aria-live="polite"`, so streamed replies are announced. Ticking timers and elapsed times are hidden from assistive tech so they do not announce every second. Their buttons carry stable labels instead.
- Icon-only buttons have an accessible name. Status marks have a text label: Running, Done, Failed, or Stopped.
- `prefers-reduced-motion: reduce` turns off non-essential animations and transitions (panel slides, overlays, message enter, shimmer, spinners, pulse, avatar character motion). Timer text still updates. See [`motion.css`](apps/desktop/src/renderer/assistant/motion.css).
- Oxlint `jsx-a11y` recommended rules run on every renderer component (see ADR 0012).

## App icon

The original four-character Color artwork at
[`apps/desktop/build/icon.png`](apps/desktop/build/icon.png) is the package
icon. Color, [Outline](apps/desktop/build/app-icons/outline.png), and
[Dark outline](apps/desktop/build/app-icons/dark-outline.png) follow the macOS
icon grid: a 1024 × 1024 transparent canvas with an 824 × 824 body centred in a
100 px margin. Color keeps the original four-character artwork and colors on a
light body. Outline draws the same characters as dark line art on the light
body. Dark outline keeps the previous Classify icon: light line art on the
dark body. The body is a continuous-corner rounded square (180 px corner
parameter). A 6 px inner outline runs along its edge, black at 18% on light
bodies and white at 28% on dark ones, so the edge reads on both Dock
backgrounds. A soft shadow (12 px down, 14 px blur, black at 30%) sits inside
the canvas. The square 824 px sources for Color and Outline live in
[`apps/desktop/build/app-icons/art/`](apps/desktop/build/app-icons/art/), and
`node scripts/app-icons.mjs` draws the one shared frame around them. Dark
outline is bundled as its complete 1024 px icon and passed through by the
script. A test fails when a committed PNG drifts from the generator.
General settings on macOS shows each asset as a radio preview. The selected
tile uses the active surface and a border. The selection changes the running
app's Dock icon and is saved on this Mac. The server icon, mobile icon, splash
icon, mobile favicon, Android adaptive layers, and web site icons are derived
from the Color artwork in the formats each platform requires.
The Dock icon shows only the chosen artwork. It never draws a bot face or
an unread sender. Unread replies and pending approvals stay in the red
count badge.
See [spec 0070](docs/specs/0070-desktop-app-icon.md).

## References

These guided the look. Nothing was copied from them.

- The user's current assistant app: the chat layout, the agent grid, and the working trace with subagent rows.
- A desktop coding assistant: the "Worked for" trace and quiet step rows, and the permission cards in its settings.
- A browser assistant's composer: permission on the left and model with effort on the right of the bottom row.
- shadcn/ui Command: the command palette's structure only.
