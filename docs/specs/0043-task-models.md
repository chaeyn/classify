# 0043. Task models

- Status: accepted (with the implementation PR)
- Milestone: P (public alpha) / server and desktop
- Issue: #841
- Related: spec 0009 (composer controls), spec 0019 (model accounts), spec 0032 (new bot), spec 0038 (image input), spec 0086 (model-only picks)

Updated 2026-12-14 for issue #1887: an automatic tier stores a model-only primary and model-only fallbacks. The server expands them across accounts at turn time. A hand-set or old explicit account entry stays pinned.

Updated 2026-12-22 for issue #2381: a bot or a folder can hold a standing default Worker engine and model, applied when `worker.start` omits those flags.

Updated 2026-12-23 for issue #2453: text-only is the default model capability. On an image turn, a head model that cannot see images is replaced by the vision-capable entries of the Visual chain in order when any exist, else the vision-capable entries of the resolved turn chain, else the chain stays unchanged.

Updated 2026-12-23 for issue #2455: DeepSeek V4.1 Flash Eco is vision-capable through a DeepSeek fact, so the Visual tier head Eco receives image turns. Other unknown DeepSeek ids stay text-only.

Updated 2026-12-26 for issue #2558: compaction uses Fast's model without an effort.

Updated 2026-12-29 for issue #2639 and spec [0129](0129-model-management-ui.md): the Default tier is the new-bot default and is shown as a compact New bot default row in Settings > Models; New bot suggests the Default tier primary when usable; the bot panel chooses between a named task tier and a direct chain, and the All bots model action also updates the Default tier. Other tier chains remain CLI-settable and the large task-tier editor stays removed.

## Goal

Give every bot, chat, and background job one shared place to choose a model. Five tiers cover the work: Default, Fast, Standard, Deep, and Visual. A person connects an account once and each tier fills itself. Changing a tier updates every bot, routine, and worker that names it.

## User stories

- After I connect my first model account, Default, Fast, Standard, Deep, and Visual each show a usable model at effort medium. I do not have to pick.
- When I add an account from another provider, that provider joins the fallback chain of each tier. The model I already have stays until it is no longer usable.
- When I remove an account, only the tiers that used it pick again. A tier I set by hand stays, as long as its model still works.
- Side work (summaries, titles, memory, check-in triage) uses Fast. Compaction uses Fast even when the bot's own model is unchanged.
- A bot, routine, or worker set to Deep uses the Deep model and effort. A concrete model on that bot still wins.
- A turn that includes an image, on a model that cannot see images, goes to a model that can see images: first among the Visual chain, then among the turn's own chain.
- The last model I pick in a chat becomes the default for the next new chat. I can switch that off.

## Scope

| In | Out |
| --- | --- |
| Tiers stored in settings and returned by `settings.get`, `settings.update`, and the `settings` event | A separate Models page (spec for #840) |
| Auto-fill from connected accounts, hand-set tiers, and reset to automatic | Ranking a tier from the wording of a task |
| Bots, routines, and workers naming a tier | Rewriting the New bot dialog |
| Fast for compaction, titles, memory extraction, check-in triage, and the skill reflector | Greeting wakes, which stay on the bot's chain |
| A vision-capable model when the current model has `images: false` and the turn has an image | An image generation tool. The row stays hidden until one exists |
| Desktop Task models section under Account | New provider icons or the Providers layout |

## Design

### Tiers

`TASK_TIERS` is `default`, `fast`, `standard`, `deep`, and `visual`. Each tier stores:

| Field | Meaning |
| --- | --- |
| `model` | Primary `{ model }` for a model-only pick, `{ account, model }` for a pinned account, or null |
| `effort` | Effort sent with that model. Null when the model has no effort |
| `chain` | Fallback entries, not including the primary. At most 8. Automatic tiers store model-only entries; explicit entries stay pinned |
| `source` | `auto` or `manual` |
| `change` | Short line when the server had to replace an unusable model. Null otherwise |
| `followChat` | Default only. When true, the last model chosen in a chat becomes this primary |

The settings value also carries `imageTool` (derived, not stored) and an optional `image` entry for a future image generation tool. `imageTool` is true only when the model tool list contains `generate_image` or `edit_image`. Until then the desktop hides that row.

`settings.tasks` is optional on the wire so an older stored value still parses. Maru Server always sends it. `settings.update` takes `task` for one tier and `image` for the generation model.

### Ranking

One table beside `models/catalog.ts` maps a family to a rank. A new family is one row. More specific ids (a mini model) are checked before the parent family. Strength is family rank, then the newest version inside that family. The lightest model is the newest version of the lowest family.

Text-only is the default capability. An unknown model id has `images: false`. Known vision families (Claude, OpenAI vision models, Gemini, DeepSeek V4.1 Flash Eco) have `images: true`; provider model lists do not claim image input on their own.

Across the usable models of connected accounts:

| Tier | Primary on a fresh fill |
| --- | --- |
| Deep | Strongest model |
| Standard and Default | Mid family. With one family that is the strongest. With two, the stronger. With three Claude families, Sonnet |
| Fast | Lightest |
| Visual | Strongest model with `images: true` |

Other connected accounts add their pick for that same tier as fallbacks. Usable accounts are those whose status is `ok`, `signed-in`, `unknown`, or `usage-limit-reached` and that have a stored model list.

Effort starts at `medium` when the model lists it. Otherwise the closest step on `min`, `low`, `medium`, `high`, `xhigh`, `max`. When none of those appear, the middle of the model's own list. When the model has no effort, the tier stores null.

### Keeping a choice

- A fresh tier (no primary yet) takes the rule above.
- An automatic tier whose primary is still usable, and whose primary and fallbacks do not name a removed account, keeps that primary and refreshes fallbacks. Adding an account therefore joins the fallback chain and does not replace a working primary.
- Removing an account re-picks only automatic tiers that named it. A hand-set tier drops a dead fallback and keeps its primary. A hand-set primary that is no longer usable is re-picked, returns to `auto`, and sets `change`.
- A hand-set tier does not gain new fallbacks.
- `change` is set only when the primary model actually changes because the previous one is unusable. It is cleared when the person picks a model or effort, or resets the tier.
- Reset to automatic re-picks that tier from the rule, clears `change`, and turns `followChat` back on for Default.

`followChat` updates Default only while the tier is still automatic. A hand-set Default stays until reset.

### Who answers

For a running turn the chain is chosen in this order. A conversation model override, when set, becomes the head of whichever chain is chosen, and duplicate entries are dropped.

1. A check-in wake, when Fast has a model.
2. The routine's tier, when the turn belongs to a routine that names one.
3. The bot's concrete chain, when it is not empty.
4. The bot's tier, when it names one and that tier has a model.
5. The Default tier. When that tier is filled automatically, and the manifest's default chat model is on an account, that model is the Default primary.
6. An empty chain. The turn ends with "this bot has no model", which is today's result when nothing is configured.

A bot or routine field `tier` is omitted when null. Setting a tier clears a concrete chain unless a chain is sent as well. A non-empty chain wins and clears the tier.

A model-only entry in any of these chains expands at turn time to every account that serves the model, ordered by remaining usage, with the existing usage-limit skip. An entry with an account stays pinned. See spec [0086](0086-model-only-picks.md).

Effort for the turn is the conversation effort, then the bot effort, then the effort of the tier that supplied the chain, then the account default. A concrete chain does not take a tier's effort. Compaction uses Fast's model when Fast has a model, and otherwise the turn's model, and sends no effort so a reasoning model does not spend the summary budget on thinking. When the head account no longer exists, the chain falls back to Default when Default's account exists. On an image turn with a head model whose `images` is false, the chain becomes the Visual chain's vision-capable entries in order when any exist, and uses Visual's effort unless the conversation set one; otherwise the chain becomes the resolved turn chain's vision-capable entries when any exist; otherwise the chain stays unchanged.

A worker `model` that is a tier name resolves to that tier's model id at launch. Any other string is a concrete model id. An empty tier fails the launch with a clear error.

Check-in scheduling treats Fast as a configured model, so a check-in still runs when the bot chain is empty and Fast is set. A greeting wake does not use Fast.

### Worker defaults

A bot or a folder can hold one standing default Worker engine and model, applied when `worker.start` omits those flags. The record is `{ scope, target, engine?, model? }` with scope `bot` (target: the bot id) or `workspace` (target: the folder). At least one of `engine` and `model` is set. `model` is a tier name or a model id. `worker.default.list`, `worker.default.set`, and `worker.default.clear` read and change them, each change is idempotent on `key`, and `maru worker default ls|set|clear` are the commands. `set` replaces the record of that target, `clear` removes it, and a bot target must be an existing bot.

`worker.start` resolves defaults for fresh launching starts (kind `terminal` or `local-agent`, no status, no adapter) before model validation, engine routing, and placement. For each of `engine` and `model`, an explicit parameter wins; otherwise the deepest workspace default covering the Worker's effective folder (the `folder` parameter, else the settings folder, else `~`) wins; otherwise the bot default. A model default applies only when the resolved engine is set. With no default, a start behaves as before. The resolved engine and model are stored on the Worker, and a re-run keeps them.

### Desktop

Settings, Account, under the model accounts: a Task models group. Each row has a title, one line of description, a model menu (provider icon and the manifest model name, connected accounts only), and a more button for effort, fallbacks, and Reset to automatic. The menu folds legacy models under More models and keeps a selected legacy model visible. Default's more button also switches "use the last model chosen in a chat". A tier shows `change` under the row. A stored account that is no longer connected shows a warning that turns use the default model. The image generation row renders only when `imageTool` is true.

### CLI

`maru settings get` prints the four account lines, then one line per tier. `maru settings set --task <tier>` sets that tier (`--model`, `--task-effort`, `--reset`, `--follow-chat`, `--no-follow-chat`). `maru bot add|set` takes `--tier` and `--no-tier`. `maru routine add|edit` takes the same. `maru worker` already accepts `--model`, including a tier name. `maru worker default ls` lists the standing Worker defaults, `set (--bot <id> | --workspace <folder>) [--engine <name>] [--model <tier or model id>]` sets one, and `clear (--bot <id> | --workspace <folder>)` removes one.

## Security and approvals

Tiers store account ids and model ids, never secrets. The model menu lists only accounts the server already returned. Hand-set models must belong to an existing account. When its model list is non-empty, the primary and fallbacks can use the manifest ID shown by `model.list` or an original ID reported by that account. Task settings retain the selected ID. Runtime requests use an original ID from the same manifest group, preferring the selected ID when the account reported it. An omitted effort is chosen from the same model metadata shown in the picker. No new permission is introduced. Effort is sent to the provider only when a tier, bot, or conversation set one.

## Test plan

- One Claude account fills all five tiers at effort medium: Deep and Visual are Opus, Standard and Default are Sonnet, Fast is Haiku, and fallbacks are empty.
- A second provider adds fallbacks and does not replace a usable automatic primary. A first fill with both accounts present picks the rule's primary.
- Removing an account re-picks only tiers that named it. A hand-set tier is kept and does not gain fallbacks. A dead hand-set model is re-picked and `change` is set.
- Resolution: a Deep bot uses Deep's model and effort; a concrete chain wins; a routine tier wins over the bot chain; a conversation override is the head; a removed provider falls back to Default; an image on a model with `images: false` uses the vision-capable entries of Visual first, else the turn chain's vision-capable entries, else keeps the chain; Fast is the compaction model; a check-in uses Fast and a greeting does not.
- Capability: unknown model ids and provider-listed models without a known vision family are text-only; Claude, GPT vision models, and Gemini are vision-capable.
- Worker defaults: a bot default engine and tier model apply to a start that omits both flags, and a folder default covers a subfolder and beats the bot default. Explicit flags win, a model-only default pairs with an explicit engine, and clearing the defaults returns the old behavior.
- The desktop section lists the five rows, shows `change`, hides the image generation row, and reset calls the server.

## Open questions

- Picking the tier from the task text is later work.
- Agent subscriptions learn the model id today. Forwarding effort through that session channel can follow once the subscription adapter accepts it.
