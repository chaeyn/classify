# 0044. Models page

- Status: accepted (with the implementation PR)
- Milestone: P (public alpha) / desktop
- Issue: #840
- Related: spec [0019](0019-model-accounts.md), spec [0034](0034-account-usage.md), spec [0043](0043-task-models.md), spec [0086](0086-model-only-picks.md), spec [0103](0103-provider-model-lists.md)

Updated 2026-12-14 for issue #1887: Available models and the task/chat model menus show each model once, grouped by provider/engine. The server builds the account chain. The advanced fallback editor and the task menu's Pin to account keep explicit account selection.

## Goal

Replace Settings → Account with a Models page. Providers is one card: each connected account is a row, and the last row connects another provider. Task models stay in this same settings section and are specified by spec 0043.

## User stories

- I connect a Claude subscription and an API key from the app, without a terminal and without typing a label.
- One account of a provider shows only the provider name. A second account of that provider adds the email or the plan so I can tell them apart.
- Each subscription row has a status label in one column. A usage ring sits beside that label only when a fraction is known. An API key or a plan with no reported usage shows the status and no ring. Needs sign-in, signed out, or an error shows the reason in that same column.
- Usage windows are behind the row menu. The ring uses the usage already on the account snapshot, including the last fraction from this session when a refresh has not brought a new one.
- Sign out and Sign in again are on the row menu. The sidebar does not show usage rings.

## Scope

| In | Out |
| --- | --- |
| Providers card, Connect popover, monochrome marks, row menu | Task model tiers (spec 0043) |
| Derived display name on the desktop and in `maru account` when `--label` is omitted | A new protocol field. `account.add` still requires a label; the app sends the derived name |
| Sign-out for every engine `maru account signin` supports, from the desktop | Vendor CLI logout. The desktop disconnects the agent, drops the sealed `engine:<engine>` secret, and keeps or hides the row locally |
| Usage ring from the account snapshot, with a session cache | Calling `usage.list` or a vendor usage URL from this page |

## Providers

One `.settings-card`. One row per grouped account (same identity on two devices is one row).

The row shows a monochrome mark in `currentColor` at one size, a title, and `Subscription` or `API key`. A subscription row is titled by its short provider name and keeps a single account plain, without a stored plan label such as "Claude Pro". An API-key row is titled by its account display name (`OpenGateway`, or the stored label) and uses a neutral mark instead of the wire vendor's mark. When that provider key appears more than once, the kind line adds the email (from `account.identity` or the label), or the plan when the label is not an email and is not the provider name. A signed-in Claude or Antigravity account with a known identity shows "Signed in as <email>" when no usage percentage replaces the status label.

The right side is a status label in a fixed column, so labels of different lengths share one edge and a long label stays on one line. A usage ring sits in a fixed slot beside that label only when a fraction is known, and the label is the percent. An API key or a plan with no reported usage shows the status label and no ring. `needs-sign-in`, `signed-out`, `unusable`, and `plan-sharing-not-granted` show the status and no ring. An error with no usage shows the error. `usage-limit-reached` can still show the ring when a fraction is known.

The `⋯` menu is Sign in again, Sign out, Usage, and Remove. Sign in again is off for an API key and while a sign-in is open. Sign out is off for an API key and when every device is signed out. Usage lists windows with `formatUsageWindow` from the account snapshot or the live Usage feed for that account, or "No usage reported yet." Remove hides an agent-engine row; other accounts use `account.remove`.

A ChatGPT account is a row like any other subscription (issue #1061): the ChatGPT mark, "ChatGPT", `Subscription`, the status, the ring, and the same `⋯` menu as the Claude row. Each account is its own row, signed in with Sign in with ChatGPT, and its models then appear in Available models, Chat model, and the composer picker. The row never says OpenAI or Codex.

Claude, ChatGPT, Antigravity, and Grok Build are chat models: a signed-in account of each lists its models in Available models, Chat model, and the composer picker. An Antigravity CLI that is already signed in on the primary counts as signed in, so its models appear without a sign-in from Maru (issue #1575). GitHub Copilot, Kiro, Auggie, OpenCode, and Pi run only as Workers (spec [0029](0029-subscription-engines.md)), so their rows read "Subscription · Workers only" and add no chat models.

Models shows no Codex row. Chats need only Sign in with ChatGPT. The Codex CLI keeps its own sign-in on each device, and Maru asks for it only when a Codex Worker needs it (Workers, below). Maru never copies the ChatGPT token into the Codex CLI.

The last control is `+ Connect`.

### Available models

Under the providers card, Available models lists each model from `model.list` once, by its readable name, grouped by provider/engine for subscriptions and by account display name for API-key accounts with a neutral mark, even when several accounts serve it. Each account offers the models its provider reports; the manifest supplies names, order and status, and subscription engine accounts also offer the provider's manifest current models because their reported list can lag. API-key and gateway accounts offer only their own list. A model the provider reports but the manifest does not know keeps its dotted version in the name and shows a New badge (spec 0086). The model id is a tooltip. Current models are shown, newest of each family first. Legacy models stay behind **More models** until that row is opened. A legacy model selected for a task tier stays visible while the row is collapsed. In the fake desktop audit the list comes from the demo controls, because the page is not talking to a server.

### Chat model

Under Available models, Chat model sets the model and effort ahead of time. The account row is the default for a new chat: its model-only pick is saved on the Default task tier, and its effort is saved with `settings.update`. Each bot row sets that bot's primary model and effort (`bot.update`) and keeps the bot's fallbacks. Effort choices come from the model manifest. The composer does not repeat these pickers; it only overrides one conversation. With no bots, the account row reads the connected account catalog directly. Opening the model menu after a catalog load failure shows one toast, with details when available. The server builds the account chain at turn time; the advanced Model fallbacks editor is where a person pins an account.

## Connect

The popover opens under `+ Connect`. Search is at the top, with `--space-3` inside the card and `--space-4` of scroll margin so it does not sit on the section tabs. On a short window the list scrolls with the page, and the last row keeps `--space-6` below it. Groups are Subscription (Claude, ChatGPT, GitHub Copilot, Grok, Kiro, Auggie, and the other subscription engines) and API (Anthropic, OpenAI, Google, xAI, OpenRouter, OpenAI-compatible). `+ Add custom provider` stays visible and asks for a base URL and a key.

Picking a subscription signs in an idle account of that provider, or adds one and starts sign-in. ChatGPT sign-in is the in-app browser flow. When it fails, the popover closes and the reason shows under the ChatGPT row (`role="alert"`, danger text); if no account was added yet, a row named "ChatGPT sign-in failed" carries the reason and Sign in again. A cancelled sign-in shows only in the popover. Picking an API provider asks for the key only, plus a base URL when the provider is OpenAI-compatible or custom. The key is not logged and the field is cleared after submit. There is no label field.

If no Maru Server is connected, the popover says to connect one.

Connect lists no Codex item, and a search for Codex finds nothing.

## Codex sign-in for a Worker

When a Codex Worker starts on a device where `codex login status` says signed out, the server does not launch it. The Worker is `needs-input` with no tmux target and only `rerun`, and its progress says "Codex is not signed in on <device>. Sign in to Codex on <device>, and the Worker starts." On the primary the server reads the sign-in again first, so a sign-in made in a terminal counts. On a joined device the reason says to run `codex login` there and then rerun the Worker.

The Worker pane of such a Worker on a primary shows one primary button, **Sign in to Codex on <device>**. It runs the same device sign-in as `maru account signin <device> --engine codex` and shows the page link, the code, and Cancel in the sign-in strip. When the sign-in finishes, the pane reruns the Worker once and it starts. If Codex is already signed in, the button reruns the Worker at once. Stop or Dismiss cancels a Worker that is still waiting.

## Sign-in and sign-out

`maru account add` and `maru account signin` take an optional `--label`. When it is omitted, the label is the short provider name. `maru account signin <id>` with no engine and no label still parses as the Claude command. At runtime, a missing account starts ChatGPT with the label "ChatGPT". An existing Claude subscription stays on Claude's page. An existing ChatGPT account uses its stored label. An API key is refused.

Agent engines (GitHub Copilot, Kiro, Auggie, Grok Build, Antigravity) sign out with `agent.disconnect` on the primary and on every other device where that engine is connected, then `account.remove` of `engine:<engine>`. Sign out and Remove both do this, so Settings → Usage drops the engine's rows on every device instead of reading a CLI login the Models page no longer lists (issue #1522). The row stays signed out so Sign in again works. Remove hides it until Connect adds it again. The override is in memory for the session.

## Marks

Marks live in `apps/desktop/src/renderer/assistant/marks/vendor/provider/`. `provider-mark-paths.ts` maps a provider id to a file, and `ProviderMark` draws it at 20 by 20. Each file is the service's real mark. The only colour change is the fill: `currentColor`, painted with the `icon/secondary` token, so every row uses the same grey. Claude is the Claude mark. ChatGPT and OpenAI share the OpenAI mark. Codex uses the Codex mark, so a Models row does not repeat the ChatGPT icon. Copilot is the Copilot mark. Antigravity is the Gemini mark. Google keeps the Google mark. An OpenAI-compatible endpoint keeps an original key, because it is not a brand. Sources and licences are in `marks/vendor/NOTICE.md`, `docs/PROVENANCE.md`, and `THIRD_PARTY_NOTICES.md`. The files do not load an image from the network.

## Sidebar

The sidebar footer keeps the account chip. Opening Models uses the existing settings section id `account`, labeled Models.
