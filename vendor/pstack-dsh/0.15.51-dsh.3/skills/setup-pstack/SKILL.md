---
name: setup-pstack
description: Configure which DeepSeek Harness models pstack uses per role and at what reasoning effort. Detects available subagent routes and writes $DSH_HOME/pstack-models.md. Use for /setup-pstack, "configure pstack models", "pstack budget", or changing pstack's model choices.
---

# Setup pstack (DeepSeek Harness)

This is the DSH adaptation of upstream pstack's `setup-pstack`. It writes `$DSH_HOME/pstack-models.md`; the DSH adapter (`docs/harness/dsh.md`) reads that file and maps each role to `subagent` fields. Never read or write `~/.cursor/rules/pstack-models.mdc` here.

## 1. Detect available models

Call `list_subagent_models` with no arguments to list the providers authorized in this environment. Call it again with each `provider` to list that provider's models, then with `provider` and `model` together to list the efforts each route supports. That is the only dependable source. If the tool is unavailable, returns no providers, or reveals no routes, the only option is `inherit-parent`. Never write a provider, model, or effort you have not confirmed. `inherit-parent` and `auto` are always valid and need no detection.

## 2. Load current state

If `$DSH_HOME/pstack-models.md` already exists, read it. Keep its `# budget` line and its role values as the current choices. Otherwise start from the defaults in step 5. A line whose role is not in step 5 is from a retired role and is dropped.

## 3. Budget, map, and confirm

**(a) Ask for a budget.** Prefer `ask_user_question` over free text. Offer exactly:

- `large — xhigh reasoning`
- `medium — high reasoning`
- `small — medium reasoning`

Name the current budget when the file records one. With no file, say that `large` matches the defaults.

**(b) Apply it.** The budget moves each role's starting effort down the ladder `xhigh > high > medium > low`: `large` keeps it, `medium` lowers one step, and `small` lowers two. A target already at the bottom stays there. No role runs above `xhigh`. Apply the target to every real `<provider> <model> <effort>` entry. If the target effort is not offered for that route, use the same model's highest confirmed effort at or below the target; if none exists, mark the role as needing a choice. `inherit-parent` and `auto` never change and have no effort token. The defaults are all `inherit-parent`, so the budget changes nothing until a role names a real route.

**(c) Choose models per role.** For the defaults there is nothing to choose: all roles inherit the parent model and run on whatever the session uses. By default the panel roles list several `inherit-parent` entries so the upstream fan-out survives: three `arena runners`, two `arena cross-judge pool` seats, and three `interrogate reviewers`. If the user wants real routes, offer only confirmed `provider model` pairs at confirmed efforts at or below `xhigh`, plus `inherit-parent` and `auto`. A panel role (arena runners, arena cross-judge pool, interrogate reviewers, swarm workers when raced) accepts a comma-separated list, and one subagent runs per entry, so the list length sets the fan-out. `inherit-parent` entries still count toward fan-out. For `arena cross-judge pool`, prefer entries from a different vendor family than the parent; if the parent vendor is unknown, keep the order the user gives and say the vendor check did not run.

**(d) Show the roles and confirm.** Display every role with its entry or entries and its starting effort, marking any value that is not confirmed as needing a choice. Ask whether to accept as-is or change specific roles. Prefer `ask_user_question`; if it is unavailable, ask in plain text. Do not write the file until the user confirms, unless the user explicitly told you to accept the defaults.

## 4. Validate

Every real entry must name a confirmed provider and model, with a confirmed effort at `xhigh` or below. `inherit-parent` and `auto` always pass. If a chosen value is unavailable, stop and ask again. Keep the role labels in step 5 exactly as written; pstack skills look them up by label.

## 5. Write the file

Write `$DSH_HOME/pstack-models.md` with no frontmatter. Include the comment block, `# defaults: 3`, a `# budget` line with the chosen label and the effort it names, and one line per role. Overwrite the whole file so re-runs stay idempotent. Shape:

```
# pstack model configuration for DeepSeek Harness. One line per role. Delete a line to fall back to inherit-parent.
# An entry is `inherit-parent`, `auto`, or `<provider> <model>` with an optional `<effort>`. Multiple entries are comma-separated and each one is one subagent.
# The DSH adapter reads this file. Cursor's pstack-models.mdc is not used here.
# defaults: 3
# budget: large (xhigh)
feature, refactoring: inherit-parent
bug-fix: inherit-parent
perf-issue: inherit-parent
hillclimb: inherit-parent
judgment and prose: inherit-parent
arena runners: inherit-parent, inherit-parent, inherit-parent
arena cross-judge pool: inherit-parent, inherit-parent
swarm workers: inherit-parent
interrogate reviewers: inherit-parent, inherit-parent, inherit-parent
```

A real entry looks like `deepseek deepseek-chat high` (three space-separated tokens in the order provider, model, effort). Use only values that step 1 confirmed.

## 6. Confirm

Tell the user the file was written with the chosen budget and roles, and that the DSH adapter applies it in new sessions. Re-running this skill updates it. In a sandbox that blocks writes outside the workspace, the write may need the user's approval; report that rather than writing somewhere else.

## 7. Offer a verification skill (optional)

Check whether the project has a way to drive the real app for proof (a `verify-*` skill, or an existing harness). If not, offer once: "Want a project-local verification skill, so agents can drive the app the way a user does and prove changes work? I can generate one with `/create-verification-skill`." On yes, read `<pstack>/skills/create-verification-skill/SKILL.md` and follow it. On no, move on without pushing.

## 8. Offer a formal verification skill (optional)

Check whether the project already has a formal verification skill (a project skill that runs a model checker, a proof, or another verifier against the code). If not, offer once: "Want a formal verification skill, so agents can prove a key property of your code holds in every case in scope, not only the cases tests reach? I can generate one with `/create-formal-verification-skill`." On yes, read `<pstack>/skills/create-formal-verification-skill/SKILL.md` and follow it. On no, move on without pushing.
