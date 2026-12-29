# 0127. Memory management UI: hub, overview, sources, history, settings, and external agents

- Status: proposed (pending review)
- Date: 2026-12-29
- Issues: [#2619](https://github.com/chaeyn/classify/issues/2619) (server, protocol, MCP), [#2620](https://github.com/chaeyn/classify/issues/2620) (desktop)
- Related: spec [0120](0120-structured-memory-and-prefetch.md) (structured memory and prefetch), spec [0124](0124-memory-external-sync-and-consolidation.md) (read-only external sync and daily consolidation), spec [0101](0101-team-memory.md) (team memory), spec [0105](0105-team-routing-work-context.md) (team routing context), spec [0074](0074-second-brain.md) (background tidying patterns), issue [#2600](https://github.com/chaeyn/classify/issues/2600)

## Problem

Classify's structured memory is powerful on the server but hard for a person to inspect and manage from the desktop app.

- Settings -> Memory is a flat record list grouped by scope and status. It has no status summary, no way to see what is indexed, no rebuild action, and no screens to browse or edit memory as readable Markdown.
- External memory sources (`memory_external_sources`, spec 0124), read-only exports (`memory_export_targets`), and daily consolidation exist only as CLI/protocol endpoints with no desktop UI. External sources currently support only `aside` and cannot be paused or toggled, so a person cannot choose which sources are active or see whether Aside is actually installed on the target device.
- There is no history of background memory work: compaction extraction runs and daily consolidation runs leave no browsable record of change counts, durations, or failures, and there is no manual cleanup button in the app.
- There is no way to control automatic memory generation or how long unpinned memory is kept.
- External agents cannot read Classify memory: the notes MCP server exposes vault tools, not memory tools, and the app cannot show a config snippet to connect an external agent.

The person asked for a friendly Memory screen modeled on Aside's memory UI: a hub with status and entries, a Sources screen that lists external providers with install detection, an Overview screen with a tree and editable Markdown document, a History screen grouped by day, an external-agent connect section, and memory generation and retention settings.

## Goal

Replace Settings -> Memory with a Memory management experience that lets the person see that memory is working, browse and edit native memory, connect or pause external memory sources, review extraction and cleanup history, run cleanup manually, control automatic generation and retention, and connect external agents to read memory over MCP.

All external memory access stays read-only, all new write paths stay owner-only, and older servers or clients keep working.

## Scope

In scope:

- Desktop Memory hub, Overview, Sources, History, Import entry, external-agent Connect/Copy config, and bottom settings.
- Server and protocol support: extended `memory.status` and `memory.reindex`, memory tree, search, editable Markdown documents, external source kinds `aside`, `obsidian`, `folder`, `file`, enable/disable toggle, provider install detection and a new device probe request, indexed source file browsing, extraction run history, unified history RPC, memory settings, consolidation RPC shapes needed by the UI, and MCP endpoint info.
- Read-only memory tools in the existing notes MCP server for external agents.
- Fallback to the current Settings -> Memory UI when the server lacks the new features.

Out of scope:

- Editing, moving, or deleting files in an external source folder. Sources remain read-only.
- Writing memory from external agents over MCP. MCP memory access is read-only in this spec.
- Free-form Markdown import into native memory records. The Import row opens the existing Settings -> Import flow (Claude Code, Codex, Grok Bot). Files and folders from other apps are connected as read-only references on the Sources screen instead of being copied, so there is no echo or duplicate ownership.
- Phases 3 and 4 of spec 0124 (auto-updated global summaries, vault topic pages).
- Mobile memory UI.
- Changing record semantics, capture admission rules, or the export Markdown format from spec 0124.
- Editing source include/exclude lists from the desktop UI (CLI keeps that; the desktop uses per-kind defaults).

## Current state

- `apps/desktop/src/renderer/assistant/MemoryRecordsSettings.tsx` is the structured memory screen inside Settings -> Memory. `MemorySettings.tsx` selects it when `memory.list` works and falls back to `LegacyMemorySettings` (file-based `BotMemoryFiles`) on older servers. `BotMemoryFiles`, `TeamMemoryPanel`, and `TeamRoutingPanel` are embedded in the current screen for bot and team scopes.
- Desktop IPC for memory records lives in `apps/desktop/src/main/server/memory-records-ipc.ts`, `memoryRecords.ts`, and `shared/memoryRecords.ts`.
- External sources are `memory_external_sources` / `memory_external_documents` / `memory_external_fts` (spec 0124 Phase 1A). `MEMORY_EXTERNAL_KINDS` is only `["aside"]`. Rows have no `enabled` flag. There is no desktop IPC for `memory.source.*` or `memory.export.*`.
- Spec 0124 Phase 2 (daily consolidation, `memory_consolidation_runs`, `memory_consolidation_changes`, and `memory.consolidate.*`) is accepted but not implemented on `main` at the time of writing. The consolidation RPC shapes in this spec are the shapes the UI expects, and should be implemented once, consistently with spec 0124.
- Automatic extraction runs inside `proposeFromHistory` (`apps/server/src/bots/soul-fast.ts` -> `storeMemories` in `apps/server/src/memory/capture.ts`) during compaction. Only the `added` and `retired` counts return from `storeMemories`; failures are swallowed by `askFast`, and nothing is stored as run history.
- Device agent detection (`apps/server/src/agents/detect.ts` with `desktopEngines` in `apps/server/src/desktop/mac-detect.ts`) already probes `aside --version`, and joined devices report agents through `agent.report` (`apps/server/src/join/agents.ts`). There is no probe for Obsidian, and `folder`/`file` sources are not supported.
- The notes MCP server (`apps/server/src/vault/mcp/tools.ts`, `/mcp` HTTP in `apps/server/src/vault/mcp/http.ts`, `classify mcp serve` stdio) exposes vault tools and uses `mcp.token.*` tokens. There are no memory tools.
- `memory.status` has `pendingReview`, `total`, `byStatus`, `byScope`, `expiringSoon`, `stale`, and `lastReceipt`. It has no chunk count, health, or last update time. `memory.reindex` re-imports legacy bot memory, rebuilds records FTS and external FTS, and mirrors bot files.

## Design

### Feature keys and compatibility

Add feature constants in `packages/protocol/src/features.ts`, advertised in `app.version`:

- `memory-source-kinds`: multi-kind sources, enable toggle, provider availability probe, indexed source file browse.
- `memory-documents`: tree, search, editable Markdown documents, and extended status/rebuild fields.
- `memory-history`: extraction run history, unified history RPC, memory settings, and consolidation RPC shapes.
- `memory-agent-mcp`: gateway endpoint info and MCP memory tools.

The desktop gates each screen or section on the matching feature. When `memory-documents` is missing (old server), Settings -> Memory renders the current `MemoryRecordsSettings` list UI as before. When only some features are missing, the affected rows or sections stay visible but show the existing "update server" state and are not clickable. Old clients ignore new optional result fields and never see new methods.

### Status and rebuild

Extend the `memory.status` result with optional additive fields:

```ts
{
  health: {
    ok: boolean,
    problems: { code: "index_stale" | "source_error" | "export_error", count: number }[]
  },
  chunkCount: number,
  lastUpdatedAt: string | null,
  lastRebuiltAt: string | null
}
```

- `chunkCount` is `count(*)` from `memory_external_documents`.
- `lastUpdatedAt` is the newest of the latest `memory_records.updated_at`, enabled source `last_sync_at`, export target `last_export_at`, latest consolidation `finished_at`, and the persisted `memory.lastRebuiltAt` setting.
- `lastRebuiltAt` is stored in the `settings` table under key `memory.lastRebuiltAt` when `memory.reindex` completes.
- `health.ok` is true when `health.problems` is empty. Problems:
  - `index_stale` (count 1) when the `memory_records_fts` row count differs from the count of indexable records, or the `memory_external_fts` row count differs from `memory_external_documents` for enabled sources.
  - `source_error` with the number of enabled sources whose `status` is `error`.
  - `export_error` with the number of export targets whose `status` is `error`.
- `memory.reindex` keeps its current behavior and result fields, adds `rebuiltAt` to the result, and writes `memory.lastRebuiltAt`. The desktop Rebuild button calls it. `memory.status` and `memory.reindex` stay readable/writable by the same callers as today.

### Overview: tree, search, and editable Markdown documents

All new methods are owner/manager methods (`requireOwner` / `requireMemoryManager`, like source configuration); bots and Workers are refused.

#### Tree

Add `memory.tree` (params `{}`) returning per-scope counts for the left tree:

```ts
{
  scopes: {
    scopeKind: "global" | "bot" | "team" | "project",
    scopeRef: string,
    active: number,
    pendingReview: number,
    archived: number,
    byKind: { fact: number, decision: number, preference: number, procedure: number, episode: number }
  }[]
}
```

Counts include only active records per kind; `archived` is the sum of `superseded`, `retired`, and `expired`. The desktop resolves bot and team display names from its existing bot and team stores; project scopes display the scope ref (or a workspace name when one matches).

#### Search

Add `memory.search`:

```ts
params: {
  query: string,            // 1..400 chars
  scopeKind?: "global" | "bot" | "team" | "project",
  scopeRef?: string,
  kind?: "fact" | "decision" | "preference" | "procedure" | "episode",
  status?: "active" | "pending_review" | "archived" | "all",  // default "active"
  limit?: number,           // 1..50, default 20
  cursor?: string
}
result: {
  records: MemoryRecordSummary[],
  external: MemoryExternalHit[],
  hasMore: boolean,
  nextCursor?: string
}
```

- Native records use the same tokenizer and coverage-first ranking as the recall selector (`apps/server/src/memory/rank.ts`, `selector.ts`), without an IDF and without a model. Native hits always sort before external hits.
- External hits come from `memory_external_fts`, only from enabled sources, grouped per document chunk, with source label, kind, path, heading, and excerpt. Archived statuses are not searched in external sources.
- `archived` matches `superseded`, `retired`, and `expired`; `all` matches every status.
- Pagination is by opaque cursor over `(score, id)`; no raw query is stored.

#### Document get and save

Add an editable Markdown document per scope (and optionally one kind):

```ts
"memory.document.get": {
  params: { scopeKind, scopeRef, kind? },
  result: {
    scopeKind, scopeRef,
    kind: MemoryKind | null,
    markdown: string,
    version: string,
    counts: { active: number, pendingReview: number, archived: number }
  }
}
"memory.document.save": {
  params: { scopeKind, scopeRef, kind?, markdown: string, version: string },
  result: {
    markdown: string,
    version: string,
    applied: { added: number, updated: number, retired: number },
    warnings: string[]
  }
}
```

- `memory.document.get` renders only `active` (unexpired) records in that scope, optionally filtered to one kind, in a deterministic Markdown format. Records are ordered by kind (fact, decision, preference, procedure, episode), then `updated_at` descending, then id. `markdown` is capped at 500 records and 100,000 characters; over the cap returns `conflict` with a clear message.
- `version` is an opaque snapshot string derived from the ordered `(id, updated_at)` pairs and the scope filter. `save` refuses with `conflict` when the current version differs.
- Document format (the IDs and metadata lines are machine-readable for round-trip editing):

```text
# Global memory

## Facts

- `mem_0123456789abcdef` Default worker model is deepseek-v4.1.
  {"kind":"decision","subject":"worker-model","tags":["model","worker"],"retention":"durable","pinned":false}
  > Optional detail line one.
  > Optional detail line two.

- `mem_fedcba9876543210` Weekly report goes out Mondays at 09:00.
  {"kind":"decision","tags":["schedule"],"retention":"durable","pinned":false}
```

- Rendering rules:
  - One `# <Scope> memory` title and one `## <Kind plural>` heading per non-empty kind section. Headings are informational and ignored on save.
  - One bullet per record: a dash (`-`) and a space, followed by a backtick-wrapped record id, a space, and the single-line summary.
  - The next indented line is one JSON metadata object on a line prefixed by two spaces: `kind` required, optional `subject`, `tags` array, `retention`, and `pinned` boolean (always written; omitted defaults on new bullets are `fact`, no subject, no tags, `durable`, unpinned).
  - Detail lines follow indented by two spaces with a `>` quote prefix and the line text; an empty detail line is just the two-space indent and `>`. Detail lines are joined with newlines.
- Parsing and save rules:
  - Blank lines and heading lines are ignored. Any other line that is not a bullet, metadata line, or detail line is rejected with `invalid_params` naming the 1-based line number.
  - A bullet with an id must reference an existing `active` record in the requested scope (and matching `kind` when filtered), and no id may appear twice. Unknown or out-of-scope ids are rejected with the line number.
  - For an existing record, differences in summary, detail, kind, subject, tags, retention, or pinned are applied with correction semantics (the existing record becomes `superseded` and a successor record is created, as in `memory.correct`). Unchanged entries are skipped. A removed bullet retires the record with reason `user_asked`.
  - A bullet without an id (or with an id line omitted) creates a new active record with the scope and kind selection, using the `memory.save` admission path. `already_remembered` results are reported in `warnings` and do not create duplicates.
  - Every new or changed record passes `guardMemoryText` (secrets, copied untrusted text, instruction-shaped summaries unless `procedure`) and the existing summary/detail caps and relative-time warnings.
  - The whole save is one transaction. Any line or validation error leaves the stored records unchanged. Success returns the re-rendered `markdown` and new `version`.
  - `save` is owner-only and refuses bots, Workers, and automated callers.

#### Source document browsing

Add owner-only methods to browse the indexed Markdown of an enabled external source:

```ts
"memory.source.tree": {
  params: { sourceId },
  result: { files: { path: string, size: number, mtime: string, chunkCount: number }[] }
}
"memory.source.read": {
  params: { sourceId, path },
  result: { path: string, markdown: string, mtime: string, truncated: boolean }
}
```

- Files come from `memory_external_documents` (already capped at 2,000 files per source and 1 MiB per file). `markdown` joins that file's chunks in ordinal order with blank lines between chunks. `truncated` is true only when the stored content exceeds the 1 MiB read cap.
- Disabled sources have no indexed documents; these methods return `not_found` for them. Content is untrusted reference data and is rendered read-only.

### Sources: provider kinds, install detection, and enable toggle

#### Model and storage

- Extend `MEMORY_EXTERNAL_KINDS` to `["aside", "obsidian", "folder", "file"]`.
- Add `enabled: boolean` to `memoryExternalSource` and `memory_external_sources` (default 1 for existing rows). Migration (next free number, 106 at the time of writing) rebuilds `memory_external_sources` to extend the `kind` CHECK and add `enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))`. The unique `(device_id, root_path)` index stays.
- Default includes by kind (`defaultExternalIncludes` in `apps/server/src/memory/external.ts`):
  - `aside`: unchanged defaults from spec 0124 (`USER.md`, `MEMORY.md`, `user/`, `work/`, `entities/`, `playbooks/`, `reference/`, `concepts/`).
  - `obsidian`: all Markdown files under the root. Empty `include` means "all Markdown files" for kinds other than `aside`; the scanner treats an empty include list as matching every `.md`/`.markdown` file. Hidden directories (including `.obsidian`), `episodic/`, symlinks, and the export marker stay hard-excluded.
  - `folder`: same all-Markdown default; additional include/exclude paths still come from the CLI or protocol params.
  - `file`: `root_path` is one `.md`/`.markdown` regular file (no symlink, at most 1 MiB). The scan manifest is that single file; renaming or deleting it removes the indexed document. `include`/`exclude` are ignored and stored empty.
- Source roots keep the existing realpath containment inside the device home, read-only behavior, secret screening, and overlap checks against export roots. `file` kind resolves the parent directory inside home and the file path inside it.

#### Provider availability and Aside install detection

Add a shared probe module (`apps/server/src/memory/source-probe.ts`) run on the primary and on joined devices:

- `aside`: `aside --version` exits 0 (the same binary probe already used by desktop engine detection). Never probes or hardcodes Aside's memory folder path. The person picks the folder path.
- `obsidian`: macOS checks `/Applications/Obsidian.app` or an `obsidian` binary on `PATH`; Linux checks an `obsidian` binary on `PATH` or `~/.config/obsidian/obsidian.json`. Other platforms return unavailable.
- `folder` and `file`: always available.
- Probes accept an injected runner/path checker so tests use synthetic paths.

Add a joined-device request `memory.source.probe` (params `{}`, result `{ kinds: {...}[] }`), advertised through `features.report.deviceRequests` and implemented in the join daemon/device handler alongside `memory.source.scan/read`.

Add protocol method `memory.source.providers` (owner-only):

```ts
params: { device: string }
result: {
  deviceId: string,
  checkedAt: string,
  kinds: {
    kind: "aside" | "obsidian" | "folder" | "file",
    available: boolean,
    version: string | null,
    reason: "not_installed" | "device_offline" | "device_unsupported" | null
  }[]
}
```

- For the primary device, the server runs the local probe.
- For a joined device, the server sends `memory.source.probe` when supported. If the device is offline, all kinds that need a probe return `available: false`, `reason: "device_offline"`. If an older online device does not advertise the request, `aside` falls back to the existing `agent.report` row (`aside` present means available) and `obsidian` returns `device_unsupported`; `folder` and `file` remain available.
- Results are cached per device for 60 seconds in server memory and refreshed when the Sources screen opens or the selected device changes.
- `memory.source.add` enforces availability server-side: adding an `aside` or `obsidian` source is refused with `invalid_params` ("Aside is not installed on <device>" / "Obsidian is not installed on <device>") when the probe says unavailable. A `device_offline` refusal asks the person to bring the device online. `folder` and `file` are always accepted.

#### Enable/disable and sync behavior

Add `memory.source.set` (owner-only):

```ts
params: { id: string, enabled: boolean }
result: { source: MemoryExternalSource }
```

- Disabling sets `enabled = 0`, stops background and manual syncing, deletes that source's rows from `memory_external_documents`, `memory_external_fts`, and any derived counts, sets `status = 'idle'`, and keeps the configured row (label, path, include/exclude). Source files are never touched. Its content no longer appears in recall or search.
- Enabling sets `enabled = 1` and triggers an immediate sync (as `memory.source.add` does today). If the device is offline it stays configured with `status = 'idle'` and syncs when the device reconnects.
- `memory.source.list` keeps its shape plus `enabled`.
- Background sync, `memory.source.sync`, and the recall external selector skip disabled sources. `memory.source.sync` with an explicit disabled `id` returns `conflict`.
- `memory.source.remove` works for any source and clears its documents and chunks as today.

### History: extraction and cleanup runs

#### Extraction runs

Automatic memory extraction at compaction (`proposeFromHistory` -> `storeMemories`) records a run row when it attempts a model call. Add migration table:

```sql
CREATE TABLE memory_extraction_runs (
  id TEXT PRIMARY KEY,                  -- mer_<16 hex>
  bot_id TEXT NOT NULL,
  conversation_id TEXT,
  turn_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  added INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0,
  capped INTEGER,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_memory_extraction_runs_started
  ON memory_extraction_runs (started_at DESC);
```

- Record one row per compaction capture call when `autoGenerate` is true and a background fast model is configured. `started_at` is taken before the model call and `finished_at` after storing. `added`/`retired` come from the `storeMemories` result; `capped` records the over-cap value when nothing was stored.
- The current `askFast` helper swallows failures and returns empty text. Change it (or add a result variant) so timeout, abort, and provider errors are distinguishable and recorded as `status = 'failed'` with a clipped English error (no prompt text, no secrets). An empty or valid "no memories" answer is a completed run with zero changes.
- When `autoGenerate` is false, no extraction call is made and no run row is written. When no fast model is configured or the fold has no person message, no run row is written.
- Run rows never include raw message text, prompts, or memory contents.

#### Consolidation runs

Spec 0124 Phase 2 defines `memory_consolidation_runs` and `memory_consolidation_changes`. This spec adds a `trigger` column (`'schedule' | 'manual'`, default `'schedule'`) to the runs table so the History screen can label manual cleanups, and fixes the RPC result shapes the desktop uses:

```ts
"memory.consolidate.run": {
  params: { dryRun?: boolean },
  result: { run: MemoryHistoryRun | null }
}
"memory.consolidate.status": {
  params: {},
  result: {
    lastRun: MemoryHistoryRun | null,
    nextRunAt: string | null,
    enabled: boolean,      // autoGenerate setting
    fastModel: boolean,
    running: boolean
  }
}
"memory.consolidate.log": {
  params: { date?: string, run?: string },
  result: { markdown: string }
}
"memory.consolidate.undo": {
  params: { id: string },
  result: { reversed: number, skipped: number }
}
```

- `run` is owner-only. It returns `conflict` when cleanup is already running or no fast model is configured. A model or validation failure during a real run writes a `failed` run row and returns it in `{ run }` instead of throwing, so History shows the failure. `dryRun` follows spec 0124 (validates and returns without writing records, logs, or rows; the desktop does not use it).
- Scheduled consolidation obeys `autoGenerate`: when off, the daily job does nothing and writes no row.
- `undo` refuses runs that are not completed consolidation runs or are already undone, matching spec 0124 reversibility rules.

If spec 0124 Phase 2 is not yet merged when implementation starts, the Core PR implements these consolidation tables and methods from spec 0124 together with the `trigger` column and these result shapes; it must not duplicate or diverge from spec 0124's schema.

#### Unified history RPC

Add owner-only `memory.history`:

```ts
params: {
  kind?: "extraction" | "consolidation",
  date?: string,          // YYYY-MM-DD in server local time
  limit?: number,         // 1..100, default 30
  cursor?: string
}
result: {
  today: string,          // YYYY-MM-DD in server local time
  runs: MemoryHistoryRun[],
  hasMore: boolean,
  nextCursor?: string
}
```

`MemoryHistoryRun`:

```ts
{
  id: string,
  kind: "extraction" | "consolidation",
  localDate: string,             // YYYY-MM-DD, server local time
  trigger: "automatic" | "manual",
  status: "completed" | "skipped" | "failed",
  startedAt: string,
  finishedAt: string | null,
  durationMs: number | null,
  changes: { added: number, changed: number, retired: number, pending: number },
  note: string | null,           // e.g. "no new activity" for skipped runs
  error: string | null,
  undoneAt: string | null,
  undoable: boolean,             // completed consolidation run, not undone
  botId: string | null
}
```

- Extraction rows map `added`/`retired` into `changes`; `changed` and `pending` are 0; `trigger` is `automatic`; `undoable` is false.
- Consolidation rows map change ops: `add` -> `added`, `merge`/`supersede`/`normalize_date` -> `changed`, `pending_supersede` -> `pending`, nothing to `retired`; `note` comes from the skipped reason when status is `skipped`; `undoable` is true for completed, non-undone runs; `trigger` is from the new column.
- Both sources are merged by `started_at DESC, id DESC` and paginated with an opaque cursor over `(startedAt, id)`. `date` filters by server-local `localDate`. `today` lets the desktop label Today and Yesterday in the server's local date even when the desktop timezone differs.

### Memory settings

Add owner-only methods backed by `settings` keys `memory.autoGenerate` (default `true`) and `memory.keepDays` (default `null`):

```ts
"memory.settings.get": {
  params: {},
  result: { autoGenerate: boolean, keepDays: number | null }
}
"memory.settings.update": {
  params: { autoGenerate?: boolean, keepDays?: number | null },  // keepDays 1..3650 or null
  result: { autoGenerate: boolean, keepDays: number | null }
}
```

- `autoGenerate`: when false, compaction memory extraction (`proposeFromHistory` memory part) and scheduled daily consolidation do not run and write no rows. Explicit `memory.save`, bot/user/CLI saves, manual extraction paths, and manual cleanup (`memory.consolidate.run` from History) still work. Toggling takes effect for new jobs; an in-flight call may finish.
- `keepDays`: when null, existing per-kind retention rules from spec 0120 apply (episode 30-day expiry, standard 90-day review, volatile 1-7 day expiry, durable forever). When set to an integer N:
  - New unpinned `standard` and `episode` records get `expiresAt = updatedAt + N days` and `reviewDueAt = null`, instead of the per-kind defaults.
  - Existing unpinned `standard` and `episode` records whose `updatedAt` is older than N days are marked `expired` by an idempotent expiry sweep. Records are never deleted.
  - `durable`, `volatile` (keeps its explicit 1-7 day expiry), and `pinned` records are unaffected.
  - The sweep runs when the setting changes, at the start of a compaction capture or consolidation run, and lazily before `memory.list`/`memory.status` answer that include expired-capable statuses. Lowering the value can expire records; raising it does not restore them (`memory.restore` still works on expired records).
- CLI parity: `classify memory settings get` and `classify memory settings set --auto on|off --keep-days <days|off>`.
- Settings changes append the standard settings event (`appendEvent({ type: "settings", ref: "memory" })`).

### External agents over MCP

- Extend the notes MCP server tools (`apps/server/src/vault/mcp/tools.ts`) with read-only memory tools, available over both `/mcp` HTTP and `classify mcp serve` stdio with existing `mcp.token.*` auth:
  - `search_memory` (`query` 1..400, optional `kind`, `scopeKind`, `limit` 1..10): uses the same selection, ranking, and rendering as `memory.recall`; native active records first, external snippets only from enabled sources and marked as reference data (never instructions). Reuses `memory.recall` logic directly.
  - `list_memory` (optional `scopeKind`, `scopeRef`, `kind`, `limit` 1..50, `cursor`): active, unexpired records only.
  - `read_memory` (`id`): one active, unexpired record with detail. Retired, pending, superseded, and expired records return a not-found tool error.
  - All three are read-only for every token scope. No memory write tools are added.
- Add owner-only protocol method:

```ts
"memory.agent.endpoint": {
  params: {},
  result: {
    stdio: { command: string, args: string[] },   // e.g. classify + ["mcp", "serve"]
    httpUrl: string | null
  }
}
```

`httpUrl` is the server's HTTP MCP URL (`<base>/mcp`) when the daemon knows a concrete client-reachable base address (its configured TCP listener host is loopback or a specific host); when it cannot know one, it returns null and the desktop offers the stdio config only. `stdio.command` is `classify` unless the server knows a resolved CLI path.

The desktop builds client snippets from this endpoint and a token created through existing `mcp.token.list`/`mcp.token.add`/`mcp.token.remove`: Claude Code CLI, Cursor `mcp.json`, Codex `config.toml`, and generic JSON. HTTP snippets carry `Authorization: Bearer <token>`. Tokens are shown once on creation as today; the read-only token option is the default in the connect dialog.

### Desktop UI

Settings -> Memory is replaced by a new `MemoryScreen` when the server advertises `memory-documents` (with sections gated per feature). The existing record list UI remains the fallback for older servers. All text is localized in English and Korean via `apps/desktop/src/shared/i18n/messages/memory.ts`.

#### Hub

- Status card: green "Working" or amber "Needs attention" dot with localized problem list from `memory.status.health`; last updated relative time; item count (`total`) and chunk count (`chunkCount`); Rebuild button calling `memory.reindex` with busy state and result notice. Hidden fields are omitted on older servers.
- Navigation rows: Overview (active and pending counts), History (last run summary or "No runs yet"), Sources (connected source count and sync state), Import (opens the existing Settings -> Import section; text explains external folders connect through Sources). Each row is a clickable list row with icon, title, one-line subtitle, and chevron. Rows whose feature is missing show the update-server notice and are disabled.
- External agents card: short description, `Connect` button (opens the connect dialog) and `Copy config` button. `Copy config` copies the stdio JSON config (`{"mcpServers":{"classify":{"command":"classify","args":["mcp","serve"]}}}`) when `memory.agent.endpoint` works; if only HTTP is available it opens the connect dialog to create a token first.
- Connect dialog: lists existing MCP tokens with name, created, last used, and Revoke; lets the person create a read-only token named "Memory" (shown once), pick a client preset (Claude Code, Cursor, Codex, Generic), and copy the generated config with `Copy config` (uses `memory.agent.endpoint`, →`httpUrl` when available, otherwise stdio). Errors shown inline.
- Settings card at the bottom: "Create memories automatically" switch bound to `autoGenerate` and "Keep memory for" selector with Forever (null), 30, 90, 180, 365 days bound to `keepDays` (custom values displayed as "N days"). Each change saves immediately via `memory.settings.update` with saving/error states; helper text explains manual runs still work and that durable or pinned records are kept.

#### Overview

- Header: back button, title, status filter (Active / Pending review / Archived), search box, and a New button opening the existing structured record form (defaulting to the selected scope).
- Two-pane layout inside the Settings modal body: a ~220px left tree and the viewer; when the container is narrower than ~560px, the tree collapses into a dropdown/menu. Tree scrolls independently; viewer scrolls.
- Tree:
  - Top search input (debounced 250 ms) calls `memory.search`; while a query is present the tree area shows grouped native results and external (read-only, source-labeled) results with snippets. Clicking a native result opens its record detail (read/read + edit via the existing record form, retire); clicking an external hit opens that source file read-only.
  - Scope roots: Global; Bots; Teams; Projects; External sources. Scope nodes expand to kind categories (Facts, Decisions, Preferences, Procedures, Episodes) with active counts from `memory.tree`; bots/teams without records are hidden; external source nodes expand to indexed files from `memory.source.tree` when enabled and the feature exists.
- Viewer:
  - Active native view: renders `memory.document.get` Markdown with the existing sanitized `<Markdown>` renderer (fenced metadata lines render as small code text). `Edit` switches the pane to a plain textarea editor prefilled with the document, with Save and Cancel; Save calls `memory.document.save` and shows applied counts or warnings. Validation errors show the server message (including line number); a `conflict` shows a banner with Reload. Switching nodes with unsaved edits asks for confirmation. Read-only empty state when no active records with an "Add memory" action.
  - Pending review view: list from `memory.list` filtered to `pending_review` for the selected scope, with approve and reject actions and expandable detail.
  - Archived view: list of superseded, retired, and expired records for the selected scope with status badge, expandable detail, and Restore for retired/expired records.
  - External file view: read-only sanitized Markdown with a "Read-only source <label> on <device>" notice; no Edit button.
  - Existing bot and team features stay reachable from the scope header: for bot scopes a "Bot memory files" action opens the existing `BotMemoryFiles`; for team scopes a "Team memory & routing" action opens the existing `TeamMemoryPanel` and `TeamRoutingPanel`.

#### Sources

- Connected sources section: cards for each configured source with kind icon/label, device name, path, enable switch, status line (Synced / Syncing / Error / Device offline / Disabled, last sync time, file and chunk counts, secret-blocked count), and actions Sync now and Remove. Turning off asks for confirmation because the indexed content is removed from search; source files are untouched. Errors show the source `lastError`.
- Add source flow: choose device, then provider cards from `memory.source.providers`: Aside, Obsidian, Folder, File. Unavailable providers are disabled and show the localized reason (for example "Aside is not installed on this device"); refresh is available via reopening or changing device. Folder/File pick a path with the desktop's native folder/file picker when the target is the local device, or a manual path field with a note that the path is on that device for a joined device. Optional label field. Add calls `memory.source.add` and shows busy/progress and inline errors.
- Read-only exports section (existing `memory.export.list`, gated on `memory-external-sync`): cards per export target with device, folder, status, last export time, error, and actions Run now and Remove (confirm; stops future exports, leaves files in place). Add export flow chooses device and folder path and calls `memory.export.add`; after adding, show the hint "In Aside, add this folder under Settings > Memories > Sources with write access Never." When the section's feature is missing, show the update-server notice.

#### History

- Header: back button, title, and "Run cleanup now" button calling `memory.consolidate.run`. Button is disabled while a run is in flight; precondition errors (no fast model, already running) show inline; a failed run shows a failure notice and refreshes the list.
- Info line from `memory.consolidate.status`: next scheduled time, "Automatic runs are off" when disabled, and a warning when no fast model is configured.
- Day-grouped list from `memory.history`: headings Today, Yesterday (computed against `today`), then formatted dates. Entries show a status icon (completed/skipped/failed), title (Auto extraction for extraction, Daily cleanup or Manual cleanup for consolidation), change summary (for example "3 changes: 2 added, 1 retired"), duration, time of day, and bot name for extraction. Skipped entries show the note; failed entries show the error text.
- Expanding a consolidation run shows token/change details, a "View log" action using `memory.consolidate.log`, and an Undo button for `undoable` runs with confirmation calling `memory.consolidate.undo` (shows reversed/skipped counts; undone runs show an Undone badge).
- "Load more" when `hasMore`; empty state "No memory activity yet".

#### IPC, shared code, and fallback

- Add a desktop memory management API (new shared types and channel definitions, main-process proxy, preload exposure, and IPC validation in the existing memory records IPC files or a sibling `memory-management-ipc.ts`): status, reindex, tree, search, document get/save, sources list/add/set/remove/sync/providers/tree/read, exports list/add/run/remove, history, consolidate run/status/log/undo, settings get/update, MCP token list/add/remove, agent endpoint, and listing bot/team context needed by the tree. Follow the existing runtime validation pattern (`parse*` in shared code, invalid params returned as errors).
- Keep existing `memory.list`/`memory.read`/`memory.save`/`memory.correct`/`memory.approve`/`memory.reject`/`memory.retire`/`memory.restore` APIs wired for the Overview record forms and fallback screen.
- Reuse the existing settings modal container and design tokens; add `memory-management.css`, theme-safe in dark and light, with container-query responsive tree collapse.

## Security and privacy

- All new management methods (`memory.tree`, `memory.search`, `memory.document.get/save`, `memory.source.*` additions, `memory.history`, `memory.settings.*`, `memory.consolidate.*`, `memory.agent.endpoint`) refuse bots, Workers, and automated callers; only the owner/UI manager can call them.
- External sources stay read-only and confined to device home paths; disabling removes derived index rows only and never touches source files. Paths are never logged; source content is untrusted reference data and is displayed only through the sanitized Markdown renderer.
- Document editing runs the existing secret, untrusted-copy, instruction, and relative-time guards on every added or changed record. The whole save is atomic; rejected saves do not partially apply.
- MCP memory tools are read-only for every token scope, return only active memory, and never expose pending, retired, or expired records or files outside indexed sources. Tokens are shown once and revoked tokens are rejected by the existing auth path.
- Memory run rows store counts, timing, and clipped errors only, never prompts, message text, or memory content. Logs remain local under the data directory and pass through the existing redaction.

## Test plan

Core:

- Status fields: health computation for stale FTS, source error, export error; chunk count; last updated/rebuild times; reindex updates `lastRebuiltAt` and preserves counts.
- Documents: deterministic render and round-trip parse across kinds, subjects, tags, details, pinning; save diff adds, supersedes changed, retires removed, rejects unknown/duplicate/out-of-scope ids and malformed lines with line numbers; atomic rollback on one invalid line; version conflict; secret and instruction rejection; over-cap errors; owner-only refusal.
- Search: native ranking matches selector expectations, archived/pending filters, external hits from enabled sources only, cursor pagination.
- Sources: kind defaults and scanning for aside/obsidian/folder/file (including single-file roots and all-Markdown include); extended kind CHECK migration and enabled default; enable/disable clears and stops index without touching files; add refuses aside/obsidian when probe says unavailable and joined offline/old device fallbacks; device probe request and provider method caching.
- History: extraction run recording on completed and failed calls (timeout/provider error), no row when disabled or no model; consolidation run manual/scheduled trigger, failed run returned, skipped note, undo flags; merged ordering, date filter, cursor, `today`.
- Settings: autoGenerate gates extraction and scheduled consolidation but not manual run; keepDays expiry for standard/episode, durable/volatile/pinned untouched, sweep idempotent, new-record expiry applies setting; CLI parity.
- MCP: search/list/read tools over HTTP and stdio, active-only filtering, external reference labeling, read-only for write tokens, revoked token refusal; endpoint method returns known HTTP URL or null and stdio config.
- Protocol schema, features advertisement, handler parity, CLI tests, server typecheck and lint.

Desktop:

- Hub renders health/status, rebuild action, row subtitles, feature-missing states, settings toggles with save/error states.
- Overview tree counts from `memory.tree`, search debounce/results, document load/edit/save, conflict reload, validation line error, pending/archived lists and actions, read-only external file view, unsaved-change prompt, responsive tree collapse, preserved bot files and team panels.
- Sources provider availability disables Aside when unavailable with reason, add flow defaults and errors, enable toggle confirm and index clearing, disable/sync/remove actions, export target actions and hint.
- History grouping Today/Yesterday/date using `today`, entry metadata for each status, manual run states, load more, expandable log, undo confirm, empty state.
- Connect dialog token creation/copy config/revoke, Copy config fallback.
- IPC validation tests for new channels; i18n key parity; old-server fallback renders the previous memory screen; renderer tests and `npm run ui:audit` in dark/light and Korean/English.

Manual verification on a real desktop connected to the primary and a joined Mac: hub status and rebuild, Overview edit round-trip, Sources add/disable Aside/Obsidian/folder/file with an unavailable provider check, History manual cleanup and undo, external agent reading memory through `/mcp` or `classify mcp serve`, and the read-only export hint with Aside.

## Open checks (verify in implementation; stop and report if one fails)

- Confirm the landing order with spec 0124 Phase 2: if consolidation tables/methods are not on `main`, implement them once in the Core issue with the `trigger` column and result shapes here. Do not create a divergent schema.
- Verify Obsidian detection paths on the primary Linux server and the joined macOS device (app bundle, binary on PATH, config directory). If detection is unreliable, keep Obsidian unavailable with a clear reason rather than allowing a false positive; folder/file remain available.
- Verify that `classify mcp serve` exists on the paths where an external agent runs (desktop app and CLI installs) and whether `/mcp` is reachable from the joined Mac; adjust the default preset to whichever transport works without extra setup.
- Confirm the three MCP memory tool names do not collide with existing vault tool names and that the MCP client tool limit is not exceeded.
- Confirm with chaeyn that `keepDays` should apply to unpinned `standard` and `episode` records only (durable and pinned always kept) as designed here.
