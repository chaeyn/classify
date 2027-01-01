# Classify design: tokens, type, and spacing

## Design tokens

Tokens are CSS custom properties. [`tokens.css`](../../apps/desktop/src/renderer/assistant/tokens.css) implements this section, and [`design.test.ts`](../../apps/desktop/src/design.test.ts) fails when a row disagrees or when body text drops under 4.5:1 on a panel surface.

Dark is the default (`:root` together with `:root[data-theme='dark']`). Light is `:root[data-theme='light']`. `settings.ts` writes the resolved theme and the pane, chrome, and sidebar fills onto `<html>`.

Semantic colours are one ink (a neutral step or a hue ramp) at a per-theme opacity. The hex values are the compiled result and are used as given. `--opacity-*` stores the percentage so a later colour can be mixed the same way. Rows written as `bg/{role}-secondary` are patterns, not variables: each role already has its compiled colour.

`--accent` uses the active bot’s avatar colour in a one-bot conversation and is neutral otherwise. `--on-accent` is the contrasting ink for filled controls. `--accent-text` uses the same hue, mixed toward black in light theme and white in dark theme. Geist, Geist Mono, and `--tracking-hangul-extra` stay. Transparent material clears `--chrome-bg` and tints the bar and sidebar at 82% in dark theme and 80% in light theme. The title bar blends into the opaque workspace surface. The docked panel and its gutter stay on that surface. The sidebar keeps its tint when collapsed. Changing material blends the chrome over 300ms.

On macOS, the main window is built with the saved material. Solid builds an opaque window in the theme's workspace colour, with no native glass or vibrancy. Transparent builds a transparent window: on macOS 26 or later it attaches a regular native Liquid Glass view below the web content, and earlier systems and builds without the native view use active `popover` vibrancy. Electron cannot change a window's transparency after it is created, so a material change restyles the web content at once, and Settings offers Restart to rebuild the native window. Windowed Transparent mode applies the theme’s sidebar tint to the expanded sidebar and outer corners. The workspace, title bar over it, docked panel, and gutter are opaque. Solid mode and fullscreen use an opaque sidebar, and the collapsed rail uses the opaque workspace fill. The window shell owns the animated sidebar color.

The `shadow/card` colour is `--shadow-tint-card`. `--shadow-card` stays the card elevation (`--shadow-base`) because existing rules use it as a `box-shadow`. `--shadow-md` is the popup shadow plus a hairline, which is what menus already draw.

Light mode overrides `--shadow-sm`, `--shadow-base`, `--shadow-lg`, `--shadow-xl`, and `--shadow-popup` with a lower opacity and a shorter blur. The shared values stay the dark theme. Popovers and modals keep that lighter shadow. A settings card in light mode has no drop shadow, only the hairline.

### Contrast

`--text-secondary` is at least 4.5:1 on pane, chrome, sidebar, elevated, and elevated-hover in both themes. `--text-tertiary` meets that bar on the dark surfaces. On light surfaces it is about 3.8:1: large-text AA (3:1) passes and body-text AA (4.5:1) does not. The mix is the specified 54% / 56% ink and is not darkened. Body copy uses `--text-primary` or `--text-secondary`. `--text-quaternary` is for marks, not words. Secondary text on `--bg-luminous` or `--bg-primary` is the wrong pair: those surfaces are the ink, and the label uses `--text-inverted` or `--text-on-primary`.

### Previous names

Renderer rules use the semantic names. The aliases below stay in `tokens.css` so Settings material, contrast checks, and any leftover reference still resolve. `apps/desktop/src/renderer/tokenSweep.test.ts` fails when other renderer CSS uses a raw hex colour or one of these previous names. `--chrome-bg`, `--chrome-bar`, and `--chrome-sidebar` stay in rules: they frost the bar and the sidebar, and they are not the solid chrome fill.

Text fields show focus with a `--border-primary-translucent` hairline on `--bg-elevated-hover`. Placeholders use `--font-sans`. A checkbox uses `--bg-primary` for the check.

| Previous | Points at |
| --- | --- |
| previous `--bg` | `--bg-pane` |
| previous `--chrome-bar` | `--bg-chrome` |
| previous `--surface-overlay` | `--bg-elevated` |
| previous `--text` | `--text-primary` |
| previous `--text-muted` | `--text-secondary` |
| previous `--border` | `--border-secondary-translucent` |
| previous `--bubble-user` | `--fill-bubble-user` |
| previous `--danger` | `--text-danger-primary` |

Same names with new values: radius (`xs` 2, `sm` 4, `base` 6, `lg` 8, `xl` 12, `2xl` 14, `3xl` 16, `4xl` 20, `full` 9999) and the shadow effects. `--text-tertiary` is now the 54% / 56% ink. `--radius-md` points at `--radius-lg` (8px). `--radius-card` points at `--radius-2xl` (14px). `--radius-toast` stays 9px. `--radius-switch` points at `--radius-full`.

Group colours and syntax colours keep their previous hues. The new set has no group slots and no code palette, and those hues already clear the surfaces they sit on.

### Type

The UI face is Geist and code is Geist Mono, both variable fonts bundled from the `geist` package under the SIL Open Font License (`apps/desktop/src/renderer/assistant/fonts/`, see `THIRD_PARTY_NOTICES.md`). Hangul falls through to the system sans. When `<html lang>` is `ko`, body and title tracking add `--tracking-hangul-extra`.

The scale runs from `--font-size-xxs` (11px) to `--font-size-xxxl` (26px). Each step has a paired `--font-leading-*` and `--font-tracking-*`. The ends are the specified sizes. The steps between them are a 1px to 2px ramp, because a full intermediate table was not given. `--text-2xs` stays 10px. `--text-xs` through `--text-xl` keep their previous pixel sizes by pointing at the matching step. `--text-2xl` stays 24px. `--text-xxxl` is 26px. Weights stay regular, medium, and semibold. Team tab pane titles use `--tab-pane-row-step` (13.5px), team dialog titles and status rows use `--tab-pane-team-header` (the 14px step), sidebar team rows match bot rows, and chat rows in the thread use `--chat-row-size` (14.5px) with `--chat-row-line` (20px) line height. The rest of the scale is unchanged.

### Language and copy

The app speaks English and Korean (spec [0050](../specs/0050-korean-ui.md)). Settings → General → Language offers System, English, and 한국어. System follows the first preferred language of the computer: Korean when it is Korean, English otherwise. The choice applies at once in every window and sets `<html lang>`. Settings → General → Voice input language is separate from the app language: it offers Same as app language (with the resolved speech locale in its label), 한국어, English, and other locales the desktop speech layer reports, marking ones that download on first use. It changes speech recognition only.

- Every string a person reads, including `aria-label`, `title`, and `placeholder`, comes from the catalogs in `apps/desktop/src/shared/i18n/messages/`. Components call `useT()`; plain modules call `t()` when they run, never at import.
- Korean sentences use 해요체 ("저장했어요", "다시 시도해 주세요"). Labels, buttons, titles, and menu items are short nouns ("저장", "새 봇", "연결 해제"). No period on labels.
- Product terms (Worker, Routine, Connector, Hook, Models, Task models, Send now, Bot computer) are proper nouns and stay in English in Korean, with a Korean particle after them ("Worker를 시작했어요"). Ordinary words are translated (봇, 팀, 메모리, 노트, 설정, 기기, 대화, 첨부, 사용량, 업데이트). Spec 0050 § Glossary; `catalog.test.ts` enforces it.
- Product and service names stay as they are: Classify, Classify Server, Claude, Codex, Gmail, Notion, GitHub, Discord, iCloud, Flow. Text that comes from the server (bot replies, server error messages, names) is shown as sent.
- Build one message with placeholders instead of joining fragments, because Korean word order differs. Counts use plural messages in English ("1 file", "2 files") and a counter in Korean ("파일 2개").
- Dates, times, and relative times format with the chosen language through the i18n helpers, never with a fixed locale.
- Korean text is usually shorter than English, but a label must never depend on it: let rows wrap, truncate titles with an ellipsis, and keep buttons on one line. `npm run ui:audit` shoots every state in both languages.

Chat Markdown displays bold text ending in punctuation even when a Hangul syllable immediately follows the closing markers. Copying the Markdown still returns the original text.

The chat input leaves placeholder text unselectable when empty and keeps typed text selectable. Spellchecking is off for message input.

### Spacing, radius, motion, layout

On macOS, native fullscreen clears the title-bar inset while the system window controls are hidden.

A streamed reply does not show its text in the chunks it arrives in. The visible draft follows the received text a word at a time at 90 characters a second or faster, and speeds up when it falls behind so it never trails by much more than 300 ms; the stored reply replaces it at once when the turn ends. Text already there when the draft first shows appears at once, and under reduced motion the text shows as it arrives (`usePacedText`, issue #1668).

Spacing stays on a 4px grid. `--space-quarter` is 1px and `--space-0-75` is 3px. Every in-thread card (choice, draft, secret, connect, run, handoff, and briefing) shares one vertical margin token (`--thread-card-gap`, pointing at `--space-5`) applied by a single `.thread` rule so cards sit evenly between neighbouring messages; adjacent cards keep one `--thread-card-gap` between them without doubling, and a message right after a card drops its extra top margin.

The collapsed sidebar draws on the workspace surface and blends to the expanded sidebar surface with the width transition. On macOS the collapsed title bar limits window dragging to a blank strip clear of the leading controls. The workspace frame uses a low-contrast half-pixel stroke. In the collapsed layout the frame starts below the title bar. The expanded frame meets the top edge with rounded corners. Footer action glyphs use 16px and the account control stays at the bottom.

`--size-titlebar` is 52px and `--size-topbar` points at it. `--size-titlebar-compact` is 44px. The bar still uses 52px; nothing switches to 44px until a compact mode is specified. `--chat-min-width` is 480px and `--secondary-min-width` is 360px; together they set when the sidebar collapses and when the side area becomes an overlay. `--palette-radius` points at `--radius-2xl` and `--palette-inset` points at `--space-2`. `--list-item-radius` points at `--radius-base`.

`--sidebar-width` defaults to `272px` and the user may drag it between 160 and 420 px (`maru.sidebar-width` in `localStorage`). Dragging below 160 px snaps to the avatar rail (`--sidebar-rail-width`), and the title-bar toggle restores the last expanded width. The resize handle is available at expanded widths. Roster layout steps follow the sidebar width: **wide** (at least 260 px, longer message previews), **medium** (160–259 px, shorter message previews), **rail** (collapsed). `--right-rail-width` stays `320px`. The bot information panel is fixed-width. Pinned bots (and their order) are stored in `maru.pinned-agents`. Unpinned bot order is stored in `maru.agent-order`. Hidden bots sync through Classify Server client prefs (`prefs.hidden.set`); on a server without the feature they stay local in `maru.hidden-bots`. Teams (name, members, session key) are stored in `maru.bot-groups`. Team order is stored in `maru.team-order`. The roster has no Recent list.

Desktop bot avatars use the dimensional character by default, including chat authors, the title bar, lists, pickers, and bot creation and editing previews. The bot color picker includes orange (`#EE7C37`) as an explicit choice. The large avatars in Bot info and an empty bot conversation add motion. Their gaze follows the pointer throughout that bot’s conversation, Bot info, and the workspace side of the title bar. The avatar palette offers sky blue, pink, lavender, red, yellow, light gray, charcoal, and mint. Charcoal uses light eyes. In the expanded sidebar, pinned and unpinned bot rows use `--bg-hover` for both hover and selection. The collapsed sidebar uses its own roster and footer spacing. Hovering or keyboard-focusing a bot extends its tile to the right to reveal its name and current activity without moving the roster or workspace. The avatar column starts with `--space-2` above it. Each 32px avatar sits in a 40px target. Selection tints a bot target and its extension with the bot’s avatar color. Selected teams use `--accent-soft`. A short rule separates the roster from the rail footer, which holds New team, Connect apps, the update button when available, and the account control. The title bar provides the sidebar toggle and New bot in both sidebar layouts.

Motion follows spec 0010 and the animate skill (`.claude/skills/animate/`). `--duration` is `--duration-normal` (.15s). `--duration-fast` is .1s, `--duration-tooltip` is .125s, `--duration-press` is .16s, `--duration-slow` is .2s, `--duration-modal` is .25s, and `--duration-slower` is .3s. Enter and exit motion uses `--easing-out` (`cubic-bezier(0.23, 1, 0.32, 1)`); on-screen movement uses `--easing-in-out` (`cubic-bezier(0.77, 0, 0.175, 1)`). The earlier `--easing`, `--easing-standard`, `--easing-sharp`, `--easing-heavy`, and `--easing-emphasized` stay for existing rules. New motion animates only `transform`, `scale`, `opacity`, and colour. Hover motion sits behind `(hover: hover) and (pointer: fine)`, and reduced motion removes transforms and stops transitions. The animate-skill rules for menus, dialogs, tooltips, toasts, press feedback, settings, and the rail live in `ui-motion.css`, requested by the entry script after startup CSS so the startup budget stays at its baseline.

| Surface | Motion |
| --- | --- |
| Sidebar collapse / expand | Sidebar width, title-bar columns, and frame inset over `--duration-slow` with `--easing` |
| Menus | Scale(0.95) from `--radix-dropdown-menu-content-transform-origin` and fade in over `--duration-slow` with `--easing-out`; fade and scale out over `--duration-fast` |
| Tooltips | Scale(0.97) from `--radix-tooltip-content-transform-origin` and fade in over `--duration-tooltip` with `--easing-out`; exit over `--duration-fast` |
| Dialogs | Scale(0.96) and fade over `--duration-modal` with `--easing-out` while the scrim fades alongside; exit over `--duration-slow`. The command palette keeps its scale and fade on Radix `data-state`. |
| New messages | Fade and a short rise over `--duration` |
| Buttons and chips | Press scales to 0.97 over `--duration-press` with `--easing-out`; reduced motion skips the scale. |
| Sidebar section toggle | Chevron rotates and fades and the section action fades in and out over `--duration-normal` with `--easing-out`. The expanded section list grows and fades in and out over the same tokens; rail lists do not animate. |
| Worker list | A pointer toggle rotates the chevron and uses the work trace expand and collapse over `--duration-slow` with `--easing-out`. The keyboard and reduced motion switch instantly. |
| Rail tabs | The active panel fades in over `--duration-normal` with `--easing-out` |
| Toast | The title-bar notice fades and drops over `--duration-slow` with `--easing-out`; the bottom-right notice rises from `--space-2` on enter |
| Home | Status marks transition colour over `--duration-normal`; the Home send button press scales, and its hover lift is gated to fine hover pointers |
| Sidebar status mark | Working bars ease `scaleY` with staggered negative delays over `--duration-1s` and `--easing-in-out`; reduced motion keeps static unequal heights. The working avatar ring and waiting dot are steady. |
| Working for… | The header and running tool labels sweep left to right in 1.8 seconds, including under the pointer. The highlight is white in dark mode and uses the primary text color in light mode. The trace body, each step group, and each step detail grow below their trigger with a short fade and slide over `--duration-slow` with `--easing-out`, and collapse the same way while the chevron rotates. Reduced motion switches the trace immediately and keeps labels static. |
| Team activity avatar | Character avatar blinks and glances while the bot works; still under reduced motion |
| Avatar stack | A joining avatar slides in from behind its neighbour and a leaving one slides under it and fades over `--duration-slow` (instant under reduced motion) |
| Tab indicator | Slides with `--tab-index` / `--tab-count` |
| Scroll-to-bottom button | Fades and moves vertically by `--space-1` over `--duration-slow`. It stops accepting pointer and keyboard input as soon as it starts hiding. Reduced motion switches visibility instantly. |
| Connection banner | Fade and a short drop on appear |

A menu opened inside a modal (Settings, a dialog) sits one step above `--z-overlay`, so it is never stacked under that modal's scrim.

### Left out of the variable set

- Opacity pattern rows that contain `{role}`. The compiled role colours are the variables.
- A distinct minimum chat width, palette radius, and list radius other than the pointers above. No separate numbers were specified.

### Avatar palette

Bot avatars have no background tile. The colour fills the shape, and the eyes use that colour mixed with 55% black (blue keeps `#1E3A8A`). Every body colour keeps at least 3:1 against both `--bg-sidebar` values. The table lives in `AVATAR_COLORS` (`apps/desktop/src/shared/agent-appearance.ts`), not in CSS tokens.

| Slot | Body | Eyes |
| --- | --- | --- |
| 1 | `#3B82F6` | `#1E3A8A` |
| 2 | `#8B5CF6` | `#3F296F` |
| 3 | `#059669` | `#02442F` |
| 4 | `#CC6A08` | `#5C3004` |
| 5 | `#DB2777` | `#631236` |
| 6 | `#0D9488` | `#06433D` |
| 7 | `#A16207` | `#482C03` |
| 8 | `#64748B` | `#2D343F` |
| 9 | `#5A940C` | `#294305` |
| 10 | `#EF4444` | `#6C1F1F` |

Group titles use the colour solid, icons use it at `--group-icon-mix` (70%), and the count chip uses `--group-count-bg`.
