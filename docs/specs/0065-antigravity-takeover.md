# 0065. Antigravity takes over when Claude runs out

- Status: accepted
- Issue: #1521
- Related: specs [0029](0029-subscription-engines.md) (Antigravity over ACP), [0034](0034-account-usage.md) (usage limits), [0043](0043-task-models.md) (task models), [0027](0027-classify-server.md) (fallback chain)

## Goal

When every Claude account in a bot's chain is at its limit, a signed-in Antigravity account answers instead of the turn failing. A Claude model that Maru lists under Antigravity starts in a Worker as well as in a chat.

## What was wrong

1. **Model ids.** `agy acp` 1.5.25 (measured 2026-12-07) names its models in two ways in the `session/new` reply. `configOptions` has a `model` option with base ids (`claude-opus-5-5`) and a separate `thought_level` option (`low`, `medium`, `high`, `xhigh`, current `high`). `models.availableModels` has one id per model and effort (`claude-opus-5-5-high`) for `session/set_model`. Chat lists and sets the base id through `configOptions`, so the Models page shows `claude-opus-5-5`. A Worker sent that id to `session/set_model`, which offers only the effort ids, so it failed with "Antigravity has no model claude-opus-5-5". A Worker also sent a task tier name (`deep`) as it was, and chat never set the thinking level.
2. **Chain.** A bot's chain holds only the entries the person picked. When they are all Claude accounts at their limit, the walk ends in an error even though Antigravity is signed in with quota left.

## Design

### Model id for a Worker

A Worker resolves its model and effort before it starts:

- A task tier name (`deep`, `fast`, …) becomes the tier's model, and the tier's effort.
- Otherwise the effort is the bot's effort, then the global effort setting.

`session/set_model` then gets the first of:

1. the model as given, when the agent offers it (`claude-opus-5-5-high`, `gemini-4-neon-high`);
2. `<model>-<level>`, where `<level>` is the offered effort suffix closest to the effort. With no effort it is the one closest to `high`, the level `agy` uses by default. `xhigh` or `max` on Claude becomes `high`, the highest `agy` offers for Claude.

Only suffixes on the effort ladder (`min` … `max`) count, so `gemini-4` never matches `gemini-4-neon-high`. If nothing matches, the Worker fails with the existing message that lists the offered models.

### Thinking level in chat

After it sets the `model` config option, chat sets the `thought_level` option to the offered level closest to the turn's effort, when the agent has that option and the level differs from the current one. A change of effort already opens a new session, so this runs once per session.

### Takeover entries

When a turn walks its chain, Maru adds a takeover entry after the chain for each agent subscription that:

- is not a Claude account (today Antigravity and Grok Build),
- is signed in (or waiting for a usage reset, which the walk skips until then),
- is not already in the chain, and
- has a stored model list.

The entry's model is the first chain model the account also lists (the head's `claude-opus-5-5` when Antigravity lists it), else the account's strongest listed model. The walk reaches these entries only after every chain entry was skipped or switched away from, so they never change who answers while the chain works. A takeover answer shows the usual "Switched to …" row with the reasons of the entries before it. The entries are not stored in the bot; the bot's chain in Settings does not change.

### Limited accounts

Unchanged and now covered by a test: an account that failed with a usage limit and a reset time has `status = usage-limit-reached` and `skip_until` set to the reset. The next turns skip it with no call until that time, then try it again.

## Scope

| In | Out |
| --- | --- |
| Worker model and effort for ACP engines | A model picker that shows each effort id |
| `thought_level` for ACP chat | Offering takeover as a one-click choice instead of trying it |
| Takeover entries for non-Claude agent subscriptions | Adding API-key or ChatGPT accounts to the takeover |

## Test plan

- `acp-model.test.ts`: the id and level picks above.
- `antigravity-workers.test.ts`: a Worker with `claude-opus-5-5` on a bot whose effort is `high` calls `session/set_model` with `claude-opus-5-5-high`.
- `fallback.test.ts`: a chain of Claude accounts at their limits plus a signed-in Antigravity account answers on Antigravity with the head's model; a limited account with a reset time is not called again before the reset and is called after it.

## Open questions

- The bot process log line `restart after turn failed` seen about every second in the issue comes from closing a live session after each failed turn. With the limits stored, later turns skip those accounts without starting a process. Whether other callers (team routing, wakes) started those turns was not checked against the real log.
- Takeover runs without asking. The issue allows either that or a one-click offer; a setting to turn it off can follow if wanted.
