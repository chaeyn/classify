# 0053. Bot Designer storage: signal packs, attachments, runs, and the built-in bot

- Status: accepted
- Date: 2026-12-15
- Issue: #1890
- Related: spec [0085](../specs/0085-bot-designer.md), spec [0041](../specs/0041-agent-history-import.md), ADR [0013](0013-replace-openclaw-with-classify-server.md)

## Context

Spec 0085 adds Designer, a built-in bot that proposes new bots from onboarding answers and from counts derived while an agent-history import runs. The import already builds an `AgentPlan` in memory. The proposal path must not read transcripts, message text, absolute paths, or file bodies after the import, and it must be able to attach an imported project's Workers and memory to a bot later. Reruns of the same import must produce the same pack.

Four pieces of state do not fit the existing tables:

- A per-`(source, device)` signal pack derived from the import plan.
- A record that a project's imported Workers and memory were attached to a bot, including the bot they came from, so a second apply moves nothing.
- One row per weekly Designer run. The weekly check is phase 8; the table lands with the other Designer storage so its shape is fixed before the rest of the feature.
- A marker that a bot is built in. Designer is the only value.

## Decision

- `import_signals (source, device, created_at, payload)` holds one JSON pack per `(source, device)`. `payload` holds slugs, counts, tool names, file names, and the `attach` data `designer.apply` needs. It never holds message text, a step summary, an absolute path, or a file body. A rerun from the same device replaces the row. A dry run or a plan with no project and no skill writes no row.
- `designer_attachments (project_key, bot_id, source, device, original_bot_id, attached_at)` records the bot a project was attached to and the bot its imported Workers came from. `project_key` is the primary key, so a second apply finds the attachment and moves nothing.
- `designer_runs (id, started_at, status, finding_kind, finding_key, card_message_id)` stores counts and ids only. It is unused until phase 8.
- `bots.built_in` is nullable and only `designer` is allowed. `bot.list` returns it as optional `builtIn`. Hand-off, team routing, team membership, duplicate checks, and Get started ignore a bot whose `built_in` is set.
- All four arrive in one migration, version 83. `SOUL_SOURCES` gains `designer` in the phase that writes SOUL through `designer.apply`, with its own migration of the `soul_changes` check.

## Consequences

- A pack is a snapshot of the import plan, not a view of stored transcripts. `designer.recommend` reads packs and never opens a source file.
- `import_signals.payload` includes `attach` data that is never returned by `designer.sources` and never sent to a model. It is server-local, like the imported files it names.
- `original_bot_id` is one value per project because one import run writes a project's Workers to one target bot. A project spread over two imports from the same device is replaced by the later pack, matching the one-row-per-`(source, device)` rule.
- A build before version 83 sees an unknown `built_in` column only after migrating; the column is additive and nullable.
