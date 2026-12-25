# 0120. Structured memory, canonical prefetch, and pre-action recall

- Status: accepted
- Date: 2026-12-25
- Issue: [#2533](https://github.com/chaeyn/classify/issues/2533)
- Related: specs [0004](0004-memory-and-profile.md) (memory and profile), [0052](0052-notes-vault.md) (notes vault), [0055](0055-bot-soul-and-handoff.md) (SOUL), [0062](0062-long-term-memory.md) (long-term memory), [0095](0095-token-half-2043.md) (token budget), [0101](0101-team-memory.md) (team memory), [0105](0105-team-routing-work-context.md) (team routing context), [ADR 0057](../adr/0057-team-memory-files.md)

## Problem

When a person asks a bot to run a task, the bot often executes commands immediately without checking prior decisions, conventions, or constraints. Inspecting the current memory stack (`apps/server/src/memory/*`, `apps/server/src/loop/context.ts`, `apps/server/src/loop/engine.ts`) exposes five structural gaps:

1. **Delayed capture.** Automatic fact capture only runs when a conversation compacts (spec 0062). Recent decisions and corrections never enter durable memory until compaction unless the bot manually edits `memory/facts.md` with generic file tools.
2. **Narrow automatic recall.** `attachRecall` runs only when `trigger === "user"` and `!quick`. Bot-to-bot handoffs (`trigger === "bot"`), team work turns, and worker-driven follow-ups receive no automatic recall. Even on user turns, the matcher requires `matched >= 2` and `coverage >= 0.5` with BM25 IDF, so short action prompts (for example a single-topic deploy or PR command with colloquial fillers) miss recall or get outranked by rare filler words.
3. **No live-session refresh for bot facts.** `sessionSources` snapshots `facts.md` until compaction or restart to preserve prompt prefix caching. Unlike team memory (`teamMemoryNote`), bot facts have no turn-note delta, so a fact written mid-session is invisible until the next compaction.
4. **No structured memory CLI or pre-action habit.** Bots only have `classify history <query>` (which searches raw chat transcripts plus flat `facts.md` lines) and raw file edits. `CLASSIFY_COMMANDS_TEXT` has no rule telling bots to check memory before acting, and no structured `save`, `recall`, `correct`, or `retire` verbs with tags, subjects, scopes, or retention.
5. **No scope isolation or recall observability.** Every bot fact lives in one flat file with no project scope, no subject-based supersession, and no receipt explaining why an expected memory was not recalled (stored vs eligible vs selected vs rendered).

## Goal

Make Classify's memory reliable and actively consulted before action without bloating per-turn tokens or adding heavy external infrastructure:

- Bots capture lasting decisions, preferences, procedures, and corrections in the same turn via a structured `classify memory` CLI instead of waiting for compaction.
- One canonical selector powers both automatic prefetch and explicit `classify memory recall`, with coverage-first ranking (no unbounded IDF), CJK/English filler and suffix handling, tag matching, and subject-based latest-wins collapse.
- Automatic prefetch covers actionable turns (`user`, `bot`, and team `answer`/`work` turns) while preserving prompt prefix caching through snapshotted Facts plus a compact live-session delta note.
- A concise pre-action rule in `CLASSIFY_COMMANDS_TEXT` directs bots to check memory before executing commands, changing configs, spawning Workers, or delegating.
- Metadata-only prefetch receipts let `classify memory diagnose` explain where a missed recall stopped (stored, eligible, selected, or rendered).

## Comparison with oh-my-hermes

This design adapts proven ideas from `oh-my-hermes` (OMH) to Classify's single-user, local-first architecture (`classify.db` + Markdown `memory/` files) and deliberately rejects mechanisms that only exist for multi-user gateways or opaque host memory.

| OMH concept | Decision | Rationale for Classify |
| --- | --- | --- |
| Canonical reviewed record store (`records/*.json`, `reviews/*.json`, POSIX packed cache) | **Adapt (lightweight)** | Classify owns its SQLite database (`classify.db`) and is single-user. Store canonical structured records in SQLite (`memory_records`) for atomic writes, locking, and queries without multi-file JSON caches or HMAC review ledgers. `memory_records` is canonical; active bot memories mirror one-way to `facts.md` (and `superseded.md` lineage) so Notes Vault and Settings -> Memory keep working, with idempotent import of existing files. |
| Scope separated from storage (`user-global`, `project`, `thread`, `channel`) | **Adopt (simplified)** | Separate logical scope (`global`, `bot:<id>`, `team:<id>`, `project:<id>`) from storage. Filter every recall through an explicit per-turn allowlist. Skip OMH's multi-user acting-principal (`principal:v1:<hmac>`) and messenger surface isolation (`direct`, `channel`) because Classify is single-user on the owner's device. |
| Closet / Drawer split (500-char summary + 8,000-char verbatim drawer, `wing`/`room` map) | **Adapt (lightweight)** | Keep compact summaries (`<= 300` chars) for prefetch and add an optional `detail` column (`<= 4,000` chars, secret-screened) read on demand via `classify memory read <id>`. Skip `wing`/`room` spatial maps and Obsidian wiki export because Classify already has Notes Vault (spec 0052). |
| SQLite FTS5 sidecar (`index.sqlite`, CJK bigrams + ASCII stemming) | **Adopt** | Classify already ships `node:sqlite` with `messages_fts`. Add `memory_records_fts` inside `classify.db` using CJK bigrams and light ASCII stemming. Keep zero external dependencies and no vector embeddings in v1. |
| Canonical prefetch selector, coverage-first ranking (no IDF), and metadata-only receipt | **Adopt** | Directly fixes Classify's recall misses on short or colloquial prompts and enables deterministic incident diagnosis without storing raw queries or summaries in receipts. |
| Lifecycle (`expire`, `retire`, `restore`, `prune`, `supersede`, retention classes) | **Adopt (simplified)** | Adopt `status` (`active`, `superseded`, `retired`, `expired`), `retention` (`durable`, `standard`, `volatile`), `subject` slug, and `superseded_by` lineage. Skip OMH's separate batch-stage/batch-apply journal. |
| Model-driven immediate capture (`auto-safe` default, `pending_review` fallback) | **Adopt (simplified)** | Immediate in-turn `classify memory save` eliminates the compaction lag. Safe writes from interactive turns activate immediately (`auto_safe`); automated turns (routine, hook, worker) or flagged writes stage quietly as `pending_review` in Settings -> Memory with no approval card. |
| Stable project identity (`project_identity/v2`, git remote hash, no basename fallback) | **Adopt (simplified)** | Derive `project:<id>` from git `origin` remote URL hash (with linked worktree `commondir` support) or an explicit `.classify/project-id` file. Never fall back to directory basename. |
| Dreaming (5-hook scheduler), offline reflect, pre-boundary session fork | **Reject / Defer** | Too much moving state for v1. Keep Classify's zero-extra-call compaction capture (upgraded to write `memory_records`) and defer scheduled reflection until real usage shows a gap. |
| Bitemporal entity graph (`graph.sqlite`), `PROJECT_TERMS.md`, MCP memory bridge | **Reject** | Unneeded complexity for Classify's core failure mode. Bots and Workers already have `classify` CLI access via turn tokens, and Classify is not wrapping an opaque third-party router. |

## Scope

In:

- SQLite tables `memory_records`, `memory_records_fts`, and `memory_prefetch_receipts` in `classify.db`.
- Canonical memory selector shared by automatic prefetch and `classify memory recall`, with coverage-first scoring, tag boost, CJK/English filler and suffix stripping, single-content-term handling, and subject latest-wins collapse.
- Stable project identity resolver (git remote hash or explicit `.classify/project-id`, worktree-safe, no basename fallback).
- `classify memory` CLI (`recall`, `read`, `save`, `correct`, `retire`, `restore`, `list`, `status`, `diagnose`) and corresponding protocol methods (`memory.*`).
- Automatic prefetch expansion to actionable non-user turns (`bot` handoffs and team `answer`/`work` turns) plus a live-session delta note in `ModelRequest.note` for newly saved records.
- Concise pre-action memory rule in `CLASSIFY_COMMANDS_TEXT` and `skills/classify/SKILL.md`.
- Compaction capture upgraded to write structured `memory_records` (with `replaces` -> `superseded_by`).
- One-time idempotent import of existing `memory/facts.md` and `memory/superseded.md` items, preserving Settings -> Memory and Notes Vault compatibility.
- Extended `eval:memory`, new `eval:bot-turn` pre-action cases, and `bench:tokens` measurements.

Out:

- Embeddings, vector databases, or external model calls for recall.
- Multi-user acting-principal isolation or messenger gateway surface classes.
- Bitemporal entity graphs, `wing`/`room` spatial maps, wiki export, or `PROJECT_TERMS.md`.
- Scheduled background dreaming or offline reflection jobs.
- Replacing `SOUL.md` (bot role and ongoing work), `profile.md` (owner bio), or `teams/<id>/memory/facts.md` (mandatory always-in-prompt team rules).
- Replacing `classify history` (raw transcript search remains separate).

## Decisions confirmed with chaeyn

1. **Legacy `facts.md` sync.** `memory_records` is the single canonical store. Active bot memories are mirrored one-way into `bots/<id>/memory/facts.md` (and `superseded.md` for superseded lineage) so Notes Vault, Settings -> Memory, and other Markdown readers keep working. The mirror is a generated export: external edits to `facts.md` are imported idempotently on startup or `classify memory reindex` but never override active records.
2. **Automated turn writes (`routine`, `hook`, `worker`, passive `read`).** Writes from automated turns stage quietly as `status: "pending_review"` in Settings -> Memory and never raise an approval card. Settings -> Memory shows the pending review count; the owner approves, edits, or rejects items when convenient.
3. **Recall note budget.** The per-turn recall note cap is 900 characters (5 lines) for matched turns. Weak or non-matching turns receive no recall note, so idle-turn prompt cost stays flat.

## Design

### Relationship with existing memory layers

Each layer keeps one clear job so records do not duplicate across stores:

| Layer | Owns | Injection |
| --- | --- | --- |
| `profile.md` | Owner identity, machines, broad preferences | Always in system prompt (existing soft cap) |
| `SOUL.md` | Bot role, scope, working style, ongoing work | Always in system prompt + live work note |
| `teams/<id>/memory/facts.md` | Mandatory team rules (spec 0101, 600-token cap) | Always in team/seat system prompt + delta note; Workers started from team |
| `memory_records` (new) | Structured durable/standard/volatile facts, decisions, preferences, procedures, episodes across scopes | Top pinned/recent facts in Facts snapshot + live delta note + canonical prefetch on actionable turns + on-demand `classify memory recall` / `read` |
| `messages` / `classify history` | Raw conversation transcripts across the bot's chats | On-demand via `classify history` and secondary fallback in recall |
| `bots/<id>/memory/facts.md` | Legacy read path and Notes Vault file; one-way generated mirror of active bot-scope `memory_records` | Imported into `memory_records` idempotently; existing readers unchanged |

### Storage and schema

Add three SQLite objects to `classify.db` (covered automatically by existing database backup and restore):

```sql
CREATE TABLE memory_records (
  id TEXT PRIMARY KEY,                  -- mem_<16 hex>
  scope_kind TEXT NOT NULL,             -- 'global' | 'bot' | 'team' | 'project'
  scope_ref TEXT NOT NULL,              -- 'default' | <bot_id> | <team_id> | 'repo:<32 hex>' | 'prj:<32 hex>'
  bot_id TEXT,                          -- authoring/owning bot id (null for owner CLI/UI)
  kind TEXT NOT NULL,                   -- 'fact' | 'decision' | 'preference' | 'procedure' | 'episode'
  subject TEXT,                         -- optional closed slug: [a-z0-9][a-z0-9-]{0,47}
  summary TEXT NOT NULL,                -- 1..300 chars, plain text, secret-redacted
  detail TEXT,                          -- optional 1..4000 chars verbatim drawer, secret-screened
  tags_json TEXT NOT NULL DEFAULT '[]', -- JSON array of up to 8 short topic tags
  status TEXT NOT NULL,                 -- 'active' | 'pending_review' | 'superseded' | 'retired' | 'expired'
  retention TEXT NOT NULL,              -- 'durable' | 'standard' | 'volatile'
  admission TEXT NOT NULL,              -- 'auto_safe' | 'manual_approved' | 'imported' | 'compaction'
  source_conversation_id TEXT,
  source_turn_id TEXT,
  superseded_by TEXT,                   -- successor record id when status = 'superseded'
  retire_reason TEXT,                   -- 'no_longer_true' | 'superseded' | 'user_asked' | null
  pinned INTEGER NOT NULL DEFAULT 0,    -- 1 for high-priority records kept in Facts snapshot
  recall_count INTEGER NOT NULL DEFAULT 0,
  last_recalled_at TEXT,
  expires_at TEXT,                      -- ISO UTC timestamp (volatile: +7d default, episode: +30d default)
  review_due_at TEXT,                   -- optional ISO UTC revalidation date (standard: +90d default)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_memory_records_scope_status
  ON memory_records (scope_kind, scope_ref, status, updated_at DESC);

CREATE INDEX idx_memory_records_subject
  ON memory_records (scope_kind, scope_ref, subject, created_at DESC)
  WHERE subject IS NOT NULL;
```

`memory_records_fts` is a disposable FTS5 virtual table indexed on normalized searchable text (`summary`, `tags`, and `subject` tokenized with CJK character bigrams and light ASCII stemming). It can be rebuilt at any time with `classify memory reindex` without data loss.

`memory_prefetch_receipts` stores metadata-only diagnostics for the most recent turns (capped to the last 500 rows, auto-pruned):

```sql
CREATE TABLE memory_prefetch_receipts (
  id TEXT PRIMARY KEY,                  -- rcp_<16 hex>
  turn_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  query_sha256 TEXT NOT NULL,
  allowlist_json TEXT NOT NULL,         -- resolved scope allowlist
  project_status TEXT NOT NULL,         -- 'resolved' | 'outside_repo' | 'ambiguous_remote'
  selected_ids_json TEXT NOT NULL,      -- ordered record ids chosen by selector
  rendered_ids_json TEXT NOT NULL,      -- prefix that fit the render budget
  exclusions_json TEXT NOT NULL,        -- aggregate counts by reason code
  created_at TEXT NOT NULL
);
```

Receipts never store raw queries, summaries, or prompt text. They support local claims up to `rendered` and never claim model adherence.

### Scopes and project identity

Logical scope is independent of storage location. Every turn builds an explicit allowlist:

- `global:default` — owner-wide facts and preferences that apply across bots and projects.
- `bot:<bot_id>` — facts belonging to this bot across its 1:1 and team seats.
- `team:<team_id>` — included when the turn runs in a team conversation, a team seat, or a 1:1 chat of a member of that team (with team-chat priority).
- `project:<project_ref>` — included only when a project identity resolves for the turn's active working directory or explicit repository context.

Project identity resolution (`project_identity`):

1. If `.classify/project-id` exists at the repository root and contains a valid `prj:<32 hex>` token, use it.
2. Otherwise read git metadata (following linked worktree `commondir`) and normalize the `origin` remote URL (strip credentials, transport scheme, and `.git` suffix), hashing it into `repo:<32 hex>`.
3. If no git repository is present, or remotes conflict without `origin`, project scope is `unresolved` (`outside_repo` or `ambiguous_remote`). Never fall back to directory basename.
4. When project scope is unresolved, the allowlist still includes `global`, `bot`, and applicable `team` scopes, and project-scoped saves refuse with guidance to initialize `.classify/project-id` or save under `bot`/`global`.

### Capture, admission, and lifecycle

**Immediate in-turn capture.** When the person states a lasting decision, preference, constraint, setup fact, or correction, the bot calls `classify memory save` in the same turn instead of waiting for compaction.

Admission rules (evaluated synchronously inside the server):

1. **Secret and injection guard.** Reject any summary or detail matching `containsSecret` or `copiesUntrusted` (copied from untrusted connector output). Reject imperative instruction-shaped summaries (for example second-person orders) unless `kind === 'procedure'`, returning a clear hint to restate as an observation or use `kind=procedure`.
2. **Duplicate and subject hints.** Normalize summary words (`itemKey`). If an identical `active` record exists in the same scope, return `status: "already_remembered"` with `duplicate_of`. If another `active` record in the same scope shares the same `subject` or has >= 60% token Jaccard overlap, still save the new record (so facts are never lost) and return `subject_held_by` / `similar_record_id` with a hint to run `classify memory correct <old_id>` if the new fact replaces it.
3. **Auto-safe vs review.**
   - Owner CLI/UI writes and interactive `user` turns (answerer role in teams, or 1:1 chat) with clean admission go straight to `status: "active"`, `admission: "auto_safe"`.
   - Automated turns (`routine`, `hook`, `worker`, or passive team `read`) cannot silently activate new memory: they stage `status: "pending_review"` quietly in Settings -> Memory and never raise an approval card, so background jobs cannot poison long-term memory. The owner reviews pending items when convenient.
   - Records containing relative time phrases (such as "tomorrow", "next week", "yesterday") are flagged with a warning or held for normalization into an absolute `YYYY-MM-DD` date.
4. **Retention and expiry.**
   - `durable`: no TTL; optional `review_due_at`. Default for `preference`, `decision`, `procedure`, and explicit `fact` saves.
   - `standard`: `episode` defaults to 30-day `expires_at`; other kinds default to 90-day `review_due_at`.
   - `volatile`: explicit only, 1 to 7 day `expires_at` (default 7 days).
   - Expiry removes recall eligibility at `expires_at`; it never deletes the row.
5. **Correction, retirement, and restoration.**
   - `classify memory correct <id> <summary>` creates a successor record, links `superseded_by` on the old row, and marks the old row `superseded` atomically.
   - `classify memory retire <id> --reason <reason>` sets `status = 'retired'` and preserves the row.
   - `classify memory restore <id>` reactivates a retired or expired row (after re-running safety checks).
   - `classify memory prune` is owner-only and hard-deletes only explicitly confirmed retired/expired rows older than a chosen age.
6. **Compaction capture (fallback safety net).** Existing compaction capture (spec 0062) stays active with zero extra model calls, upgraded to insert structured `memory_records` (`admission: "compaction"`) and retire replaced records via `superseded_by`.

### Canonical selector and ranking

Both automatic prefetch and `classify memory recall` call one function: `selectMemoryRecall(db, request)`.

1. **Eligibility filter (fail-closed).** Admit only rows where `status = 'active'`, `(scope_kind, scope_ref)` is in the turn's allowlist, and `expires_at IS NULL OR expires_at > now`. Record excluded counts by reason (`scope_mismatch`, `expired`, `superseded`, `retired`, `pending_review`).
2. **Subject collapse.** Within each `(scope_kind, scope_ref, subject)`, consider all non-retired records (including expired/superseded) so an older value for a subject never resurfaces when a newer value expires. Only the newest active record for a subject competes for ranking.
3. **Query tokenization and filler stripping.**
   - Split scripts into Latin/ASCII words (with light English stemming: plural, `-ing`, `-ed`, `-ly`, `-ment`, `-ion`), numbers, and CJK runs.
   - Strip closed lists of English and Korean interrogatives, chat fillers, discourse particles, and request verb endings before computing content terms.
   - Preserve uppercase acronyms of 2+ letters (such as `PR`, `CI`, `DB`, `UI`, `API`) as content terms.
   - If stripping collapses all content terms, fall back to unstripped tokens before giving up.
4. **Coverage-first scoring (no unbounded IDF).**
   - Primary key: **content-term coverage** across `summary`, `tags`, and `subject`. A match in `tags` or `subject` weighs 2x a summary match so topic keywords reliably trigger recall even when wording differs.
   - Drop unbounded IDF so a rare colloquial chat word never outranks a shared domain topic.
   - Secondary key: saturating term frequency normalized by coarse length bands (BM25F without IDF), so near-equal summaries tie cleanly.
   - Tie-breaker: recency (`updated_at` / `created_at`) plus saturating recall-usage buckets (`0`, `1-2`, `3-9`, `10+`, decaying after 30/180 days without recall).
   - Temporal queries (such as "recently", "latest", "last decision") widen the top relevance band so recency dominates among matching records.
5. **Match threshold (fixing short action prompts).**
   - When the query has `>= 2` content terms: require `matched >= 2` and `coverage >= 0.5`, OR a direct `subject`/`tag` exact hit.
   - When the query has exactly `1` content term (common in short action commands like a single-word deploy or release prompt): allow `matched === 1` when the term matches a `tag`, `subject`, or a `>= 2`-character CJK / `>= 2`-letter acronym / `>= 4`-letter ASCII content term in `summary`.
   - When nothing matches, return an empty prefetch pack (do not dump unrelated records).

### Automatic prefetch, caching, and making bots check memory before acting

Four reinforcing mechanisms close the gap between stored memory and bot behavior:

1. **Expanded automatic prefetch triggers.**
   - Run `attachRecall` on `user` turns, `bot` turns (bot-to-bot delegations and handoffs), and team `answer` / `work` turns.
   - Keep `quick`, `retry`, and passive team `read` turns excluded.
   - Render up to 5 records within a 900-character recall budget (still compact, prefix-ordered: if a record does not fit, stop rather than letting a smaller lower-ranked record jump ahead).
   - Format each line with its record id, scope, kind, date, and optional `[detail]` marker when a verbatim drawer exists:

     ```text
     [memory] Recalled for this turn. Verify before acting; run `classify memory read <id>` for [detail].
     - [mem_a1b2c3d4] (project, decision, 2026-12-21, subject:worker-model) Default worker model is deepseek eco; use Antigravity Neon for hard tasks.
     ```

   - Store the rendered recall note once on the turn's input message row (just like spec 0062) so prompt replay stays byte-identical and preserves prefix cache.
   - Persist a `memory_prefetch_receipts` row for every evaluated turn.

2. **Live-session delta note (no prefix cache break).**
   - Keep `sessionSources` snapshotting the Facts section (`pinned` + newest active bot/global records fitting the Facts prompt cap) so the system prompt never mutates mid-session.
   - Mirror `teamMemoryNote` (spec 0101): if any `active` record in the turn's allowlist was created, corrected, or retired after the session snapshot timestamp, append a compact `[memory-delta]` block (capped at 400 chars) to `ModelRequest.note` until the next compaction or restart takes a fresh snapshot.

3. **Dedicated `classify memory` CLI (and `classify history` kept for transcripts).**
   - `classify memory recall <query> [--scope global|bot|team|project|all] [--kind ...] [--limit 1-10]`
   - `classify memory read <id>` (prints full summary, metadata, tags, lineage, and `detail` drawer)
   - `classify memory save <summary> [--kind fact|decision|preference|procedure|episode] [--scope bot|team|project|global] [--subject <slug>] [--tags a,b] [--retention durable|standard|volatile] [--replaces <id>] [--detail <text>] [--pin]`
   - `classify memory correct <id> <summary> [--tags ...] [--subject ...] [--detail ...]`
   - `classify memory retire <id> --reason <no_longer_true|superseded|user_asked>`
   - `classify memory restore <id>`
   - `classify memory list [--scope ...] [--status active|pending_review|superseded|retired|expired] [--limit N]`
   - `classify memory status` (counts by scope/status, stale/expiring soon counts, last receipt summary)
   - `classify memory diagnose --query <text> [--id <record_id>] [--turn <turn_id>]` (reports `last_proven_stage`: `none | pending | stored | eligible | selected | rendered` and exact exclusion reason from the selector + receipt)
   - Workers with turn tokens (ADR 0065) may call read-only `classify memory recall` and `classify memory read`, just like `classify history`.

4. **Pre-action prompt rule in `CLASSIFY_COMMANDS_TEXT`.**
   Replace the single passive `Facts:` line with two tight operational lines (~50 tokens total):
   - `Before running commands, editing repo/config, spawning Workers, or delegating, check recalled memory; if a repo, tool, workflow, or prior decision may have rules not in context, run classify memory recall <topic> first (and classify history <query> for past chats).`
   - `When the person states a lasting decision, preference, procedure, or correction, call classify memory save (or correct --replaces <id>) in the same turn.`

### Compatibility and migration

- **Protocol feature gating.** Add `memory.recall`, `memory.read`, `memory.save`, `memory.correct`, `memory.retire`, `memory.restore`, `memory.list`, `memory.status`, and `memory.diagnose` as additive protocol methods (spec 0048). Older clients ignore them; CLI prints the standard server-update message on `unknown_method`.
- **Import from `memory/facts.md` and `memory/superseded.md`.** On first startup after migration (or via `classify memory import-legacy`), parse existing `bots/<id>/memory/facts.md` into `memory_records` (`scope_kind='bot'`, `kind='fact'`, `retention='durable'`, `admission='imported'`) and `superseded.md` into `status='superseded'` rows. Idempotent by normalized `(bot_id, itemKey)`. Never delete or overwrite the legacy Markdown files.
- **Settings -> Memory and Notes Vault.** `memory_records` is the single canonical store. Every write that changes an active bot-scope record regenerates a one-way mirror in `bots/<id>/memory/facts.md` (and `superseded.md` for superseded lineage), so Notes Vault, existing Markdown readers, and Settings -> Memory keep working. External edits to `facts.md` are imported idempotently on startup or `classify memory reindex`; they never override active records. Phase 4 upgrades Settings -> Memory to read and write through `memory.*`, with a fallback to legacy files on older servers.
- **Zero breakage for `SOUL.md`, `profile.md`, and `teams/<id>/memory/facts.md`.** All three keep their exact existing files, caps, and prompt sections.

## Security and privacy

- All memory stays local in `classify.db` on the main device. No external embedding API, no cloud sync, no extra model calls on recall.
- Every write passes `containsSecret` and `copiesUntrusted` checks before storage; `detail` drawers are secret-screened with the same guard.
- Automated turns (`routine`, `hook`, `worker`, passive `read`) cannot silently activate memory; they stage `pending_review` quietly in Settings -> Memory with no approval card.
- Prefetch receipts store only IDs, SHA-256 query digests, scope allowlists, and aggregate exclusion counts — never raw queries, summaries, or prompt payloads.

## Phased implementation plan

Each phase is one focused PR (or paired server/UI PRs) referencing the parent issue:

### Phase 1: Schema, project identity, canonical selector, and legacy import (Classify Core)

- Add `memory_records`, `memory_records_fts`, and `memory_prefetch_receipts` migrations in `apps/server/src/db/schema.ts`.
- Implement `project_identity` resolver (git remote hash + `.classify/project-id`, worktree-safe, no basename fallback).
- Implement `selectMemoryRecall` (eligibility, subject collapse, CJK/EN filler & suffix stripping, coverage-first scoring without IDF, single-content-term handling, budget prefix rendering).
- Implement idempotent legacy importer from `memory/facts.md` and `memory/superseded.md`, and the one-way `facts.md` / `superseded.md` mirror generator that runs after bot-scope writes.
- **Verification:** unit tests for schema, project identity (worktree, conflicting remotes, outside repo), ranker (Korean/English short action prompts, filler traps, subject collapse, expiry), and `npm run eval:memory` showing improved recall and zero regression on stale/wrong-note metrics.

### Phase 2: Protocol methods, `classify memory` CLI, and admission guards (Classify Core)

- Add `memory.*` RPC methods in `packages/protocol` and `apps/server`.
- Implement `classify memory` CLI subcommands (`recall`, `read`, `save`, `correct`, `retire`, `restore`, `list`, `status`, `diagnose`, `reindex`).
- Enforce secret/untrusted guards, instruction-shaped refusal, duplicate/subject hints, and interactive vs automated turn admission policy.
- Allow Workers with turn tokens to call read-only `classify memory recall` and `classify memory read`.
- Update `skills/classify/SKILL.md` with the `classify memory` reference section.
- **Verification:** CLI and protocol tests for every subcommand, caller-turn matrix (user, team answerer, team reader, routine, worker), secret/injection rejection, subject replacement, and old-server `unknown_method` handling.

### Phase 3: Prefetch integration, live delta note, compaction upgrade, and pre-action prompt rule (Classify Core)

- Switch `attachRecall` to `selectMemoryRecall` and extend triggers to `user`, `bot`, and team `answer`/`work` turns; persist `memory_prefetch_receipts`.
- Add `[memory-delta]` to `ModelRequest.note` for mid-session writes so prompt prefix caching stays intact.
- Upgrade compaction capture (`capture.ts`) to write structured `memory_records` with `superseded_by`.
- Update `CLASSIFY_COMMANDS_TEXT` with the concise pre-action memory rule.
- **Verification:** engine tests for `user`/`bot`/`seat` prefetch, prefix-cache stability (system prompt unchanged when a record is saved mid-session, delta note appears next turn and clears after compaction), `bench:tokens` before/after comparison (target <= +60 prompt tokens on idle turns), and `eval:bot-turn` behavioral cases confirming bots call `classify memory recall` before acting and `classify memory save` on new user constraints.

### Phase 4: Settings -> Memory UI and recall diagnostics (Classify UI)

- Upgrade Settings -> Memory to browse `memory_records` by scope (`Global`, `Bot`, `Team`, `Project`) and status (`Active`, `Pending review`, `Superseded`, `Retired`), with approve/reject for `pending_review`, inline edit/correct, retire/restore, and optional detail drawer preview.
- Add a quiet recall indicator or expandable recall receipt view in turn diagnostics (optional, non-intrusive).
- Gate cleanly on `memory.list` with fallback to legacy `facts.md` view on older servers.
- **Verification:** renderer unit tests and `npm run ui:audit` in dark/light themes and Korean/English locales.

## Open questions

None. All three review questions are resolved in Decisions confirmed with chaeyn.
