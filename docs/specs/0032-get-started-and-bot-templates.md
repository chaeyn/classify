# 0032. Get started and bot templates

- Status: accepted (with first implementation)
- Milestone: public alpha (first run with no setup, PRODUCT.md §14)
- Issue: none yet
- Related: spec [0022](0022-required-tools-setup.md) (Setup check, Maru Server install), spec [0038](0038-main-device.md) (the server step), spec [0027](0027-classify-server.md) (§2.1 bots, §3.1 bot folder), spec [0029](0029-subscription-engines.md) and [0030](0030-headless-signin-and-memory.md) (subscription sign-in), spec [0006](0006-classify-bots-and-skills.md) (Maru Bot packages, still LATER), DESIGN.md (New bot, Get started)

## Greeting delivery

The server marks a new bot’s greeting reply with optional `forUser: true`. Desktop keeps this reply visible in live events and history even though a wake started the turn. Other background work stays hidden.

## Goal

A person who installs Maru reaches a first reply from a bot without reading the README. Three things stand between a new install and that reply: a paired Maru Server, a model account, and a bot with instructions. Each one already has a screen. Nothing told a new user the order, and a new bot started with an empty `instructions.md`.

This spec adds two small things:

1. **Bot templates** on Maru Server: a short catalog of starter bots. A bot created from one starts with written instructions and a role.
2. **Get started** in the desktop app: three steps in the empty chat area that tick off as the server, an account, and a bot appear.

## User stories

- I open Maru for the first time and see what to do first, with one button for it.
- I finish a step in Settings and the list moves to the next step without my doing anything.
- I create my first bot in one click and it already knows what kind of bot it is.
- I already use Maru, update the app, and never see the steps.
- I skip the steps and can bring them back from Settings → Setup check.
- From a terminal, `maru bot add helper Helper --template assistant --chain <account> <model>` gives the same bot the app would make, and `maru account add <id> --engine claude --label <label>` adds the Claude subscription the app's Account screen adds.

## Scope / non-goals

| In | Out |
| --- | --- |
| Template catalog in the server, `bot.templates`, `template` and `instructions` on `bot.create` | Maru Bot packages, sharing, and import (spec 0006) |
| `maru bot templates`, `maru bot add --template` | Templates that add skills, connectors, or routines |
| Template picker in New bot | Editing instructions in the New bot dialog |
| Get started steps, skip, reopen | A full-screen wizard; installing or pairing from inside the steps |
| Skipping the steps on an install that is already paired | Telemetry of step completion |

## Design

### Bot templates (server)

`apps/server/src/bots/templates.ts` holds the catalog. A template is `{ id, name, role, description, instructions, starter }`:

| Field | Meaning |
| --- | --- |
| `id` | A slug. `assistant` is the default first bot. |
| `name` | The suggested bot name. |
| `role` | The role title stored in the bot's appearance. |
| `description` | One sentence for the picker. |
| `instructions` | The starting `instructions.md`. `{{name}}` stands for the bot's name. |
| `starter` | A first message the user can send. |

The first catalog has five templates: `assistant`, `coder`, `researcher`, `briefer`, and `writer`. Every template shares one "How you work" block: end a turn with something the user can keep, never report a step that did not run, keep durable facts in `memory/facts.md`, and leave a message for another person as a draft (spec 0028 §7).

Protocol:

- `bot.templates {}` returns `{ templates }`.
- `bot.create` takes two more optional fields. `template` is a template id; an unknown id is refused with `not_found` and no bot is created. `instructions` is the text of `instructions.md`; when both are given, `instructions` wins.
- The server writes `instructions.md` once, when the bot folder is created, with `{{name}}` replaced by the bot's name on one line. A resend of the same `bot.create` returns the same bot and leaves the file alone.
- When the request names a template and no `appearance.role`, the bot gets the template's role.

Commands (decision 9 of the spec 0027 plan: everything the app can do is a `maru` command): `maru bot templates` lists the catalog, and `maru bot add <id> <name> --template <id>` uses one. `maru bot set` refuses `--template`: a template is a starting point, not a setting.

A template adds nothing the user could not type. It writes one file in the bot folder and one appearance field, and the user edits both afterwards.

### New bot (desktop)

The dialog offers no templates (#1681). A new bot always starts blank: Create sends the name, and the user adds instructions later in the bot's files. Templates stay available through `maru bot add --template`.

A **Model** row follows. A bot with no fallback chain and no task tier uses the default task model when one is set (spec 0043). With none, it cannot answer ("this bot has no model"), so the dialog asks once. The menu lists every model of the server's accounts. It starts on the model the newest bot uses, or on the only usable model; otherwise it reads "Pick a model" and Create waits for a choice. Create sends the choice as a one-entry chain. With no model account the row is hidden and the bot starts with no model, as `maru bot add` without `--chain` does.

### Get started (desktop)

The steps replace the empty state of the chat area while no bot is open:

| Step | Done when | Action |
| --- | --- | --- |
| Choose where Maru lives | the server status is connected | Three cards: This computer, Another computer I sign in to over ssh, and A computer that already runs Maru. Each opens one dialog that installs, starts, and pairs in place (spec [0038](0038-main-device.md), First run). While the server connects: Open Connection settings |
| Connect a model account | one account is usable (its ring is green) | Connect an account (opens Settings → Account) |
| Create your first bot | one bot exists | Create your first bot (opens New bot with the `assistant` template picked) |

- A compact language picker above the steps offers System, English, and 한국어 from the same store and options as Settings → General. Changing it re-renders the steps and their live details at once, keeps the current step, the place choice, and a typed name, and Settings shows the same value afterwards.
- Steps are derived from live state. Nothing is stored per step, so a step finished in Settings or with `maru` ticks off by itself, and a step that stops being true (the server goes away) becomes current again.
- The first step that is not done is the current one and is the only one with buttons or cards.
- The server step's dialog lists what the app will do and asks once. It then shows one row per stage (Check, Install, Start, Connect; an address has only Check and Connect) with the last output line. A failed stage shows the reason, **Try again** reruns from that stage, and **Choose another place** returns to the cards. The app writes its paired-server file only after the first `hello` succeeds.
- **Skip setup** closes the steps. When all three steps are done the steps close by themselves.
- What is stored, in the app's `setup-check.json`: `getStarted { flowVersion, closedAt, outcome }` with `outcome` `completed` or `dismissed`. The version lets a later change of the steps decide whether to show them again.
- **An install that is already paired never sees the steps.** The first time the app reads the record and finds none, it closes the flow as `completed` if a Maru Server is paired, and opens it otherwise.
- A damaged record with either field of a closed flow is read as closed, so the steps do not come back by accident.
- Settings → Setup check has **Show Get started**, which reopens the steps.

### What came from the reference

The step list and its storage follow ideas read in the Orca desktop app (MIT): a versioned flow record, skipping the flow on an existing install, and recovering a closed flow from a damaged record. Orca's bot template catalog (a starter text per template, grouped by purpose) is the model for the catalog here. No code was copied; see `docs/PROVENANCE.md`.

Two things in that app were looked at and left out. It reads subscription usage from vendor endpoints with the agent CLI's own sign-in token; Maru does not read or reuse a CLI's credentials (spec 0029). Its bots receive outside messages through a hosted relay; Maru has no hosted part.

## Security and approvals

- Templates are text in the server's source. They are not fetched, and a template cannot name tools, permissions, or a model.
- `instructions` on `bot.create` is the same text a client could write with `bot.files.write` after the create, and it lands in the same file with the same mode.
- Get started runs nothing until the person confirms a place in its dialog. The installer runs without sudo in the home folder, and ssh runs with `BatchMode`, so it never asks for a password.

## Test plan

- Server: the catalog has unique slugs and the placeholder heading; a bot created from a template has the named instructions and the role; `instructions` wins over `template`; an unknown template creates nothing; a resend does not rewrite the file; `--template` parses for `bot add` only.
- Protocol: samples and the settings parity list include `bot.templates`.
- Desktop: the step model (order, details, completion); the stored record (new install, already paired, damaged record, close once, reopen); the steps component per server state, including picking 한국어 on the first step while keeping the current step and typed input; the chat area shows the steps, returns to the empty state after Skip, and closes the flow when all three are done.
- UI audit: `first-run` (account step), `first-run-offline` (server step with the three cards), `place-ssh-check` (the ssh dialog in Check), `place-failed` (a failed Install), `first-run-bot` (bot step), and `new-bot`.
- End to end: `npm run e2e:get-started` starts a real Maru Server and the real app in temporary folders with a local test model. It chooses This computer in the server step, where the probe finds the test server installed, so the dialog skips the install, gets a code with that server's `maru`, and pairs at the port in its `config.json`. It then adds a custom OpenAI-compatible account through Settings → Models (the app tests it on save, so the account step ticks by itself), creates the first bot from the dialog, sends a message, and checks the reply, the blank instructions on disk, the model request, the stored record, and a restart. The first run of this script found the missing model on a bot created in the app.

## Open questions

1. Should a template be able to turn on built-in skills or propose a routine (off by default), as a Maru Bot package would (spec 0006)?
2. ~~Should the bot's first chat show the template's `starter` as a suggestion?~~ Yes, as chips, and without a template picker (the New bot dialog stays blank, see #1681 above). Every bot's chat shows what it needs and four starter tasks only in a new chat: no messages, or only the bot's first greeting. Any other row hides them (a second bot message, a routine result, a card, a file, or a user message). The block sits inside the thread's scroll content after the last row, so it scrolls with the messages and never clips the thread. Pressing a chip sends its text. One default Assistant set serves all bots; the desktop holds its texts (`apps/desktop/src/shared/starter-tasks.ts`, English and Korean) so they can be translated. The protocol's `starter` field stays unused by the app.
3. ~~Should the server step install and pair in place, without opening Setup check?~~ Yes. Spec 0038 (First run) replaced the step with "Choose where Maru lives", which does both in its own dialog.
