# 0096. Halve Maru Server latency and memory

- Status: proposed
- Issue: #2044 (closes #2034 when Phase B lands)
- Related: [docs/perf/2027-01.md](../perf/2027-01.md) (today's numbers), [ADR 0030](../adr/0030-claude-agent-sdk-for-api-key-accounts.md) (SDK for API-key accounts only), [ADR 0025](../adr/0025-claude-adapter-in-the-data-folder.md) (adapter in the data folder), spec [0027](0027-classify-server.md)

## Goal

Every metric in #2044 drops by at least half from today's measured value, or chaeyn gets the profile that shows why it cannot without changing behaviour and picks a weaker target. Two metrics reach 50% with the fixes below. The four memory metrics do not: the floor is Node itself and the Claude Code process, which Maru does not build. The choices are in [Decisions for chaeyn](#decisions-for-chaeyn).

## Method

- **Machine.** AMD Ryzen 9 9900X (12 cores, 24 threads), 58 GB RAM, Linux 7.0, Node v24.24.0, Claude Code 2.1.347, `@agentclientprotocol/claude-agent-acp` 0.108.1 with `@anthropic-ai/claude-agent-sdk` 0.3.326. The host is shared; load average was 4 to 12 during the runs. Compare before and after only on this machine.
- **Code.** origin/main at `b5387320`. No server or package code changed between that commit and `c386156c`, the base of this spec.
- **Harnesses.** `bench:baselines` (idle RSS, busy RSS, turn start) and `bench:ttft --turns 6 --wire sdk,chat`, five runs each, each run in a fresh temporary data folder. `bench:large` was not rerun: its turn-start row is the same code path as `bench:baselines`, and its other rows are not #2044 metrics.
- **Profiles.** The tools below were run once, are not in this PR, and are rebuilt in Phase 0:
  - A CPU profile of 20 sends over the inspector, filtered to the send-to-model-request windows by CLOCK_MONOTONIC timestamps.
  - Wall-clock marks at ten points of the turn-start path, 20 sends per run.
  - Heap snapshots, V8 space statistics, and `/proc/<pid>/smaps` at idle and after load.
  - A process-tree PSS harness: the daemon, one Claude subscription account, three bots, two turns each, against the fake model.
  - A read-only snapshot of the live `maru.service` cgroup, five samples 30 s apart.
- **Prototypes.** Each fix below was tried as a throwaway patch to the built `dist` or as a standalone script. Each was measured with the same harness as its baseline, five runs unless a row says otherwise. Every "measured" number in this spec comes from those runs. "Inferred" marks a number derived from measured parts.

## Baseline

Five runs, median [min to max].

| # | Metric (#2044) | 2027-01 report | Re-measured | Target (50%) |
| --- | --- | ---: | ---: | ---: |
| 1 | API-key wire, later turns: send to first token | 265 ms | 263 ms [251 to 295] | ≤ 132 ms |
| 2 | Turn start to model request, largest conversation | 26.9 ms | 28.4 ms [25.9 to 28.7] | ≤ 13.4 ms |
| 3 | Daemon idle RSS | 160.5 MB | 159.6 MB [158.8 to 160.4] | ≤ 80 MB |
| 4 | Daemon busy RSS (300 deltas, 8 subscribers) | 223.6 MB | 222.6 MB [218.4 to 262.8] | ≤ 112 MB |
| 5 | Maru processes, sum PSS | 1,188.5 MB (live: 3 Claude conversations, 5 viewers) | lab, 3 Claude conversations: 692.0 MB [610.6 to 701.3]; live now, 1 Claude conversation, 5 viewers: 771.1 MB [765.1 to 791.2] | half |
| 6 | Claude Code child + `mcp-stdio` per live conversation | ~230 to 260 MB RSS + 48 MB | lab: 202 MB RSS (145 MB PSS) + 48.5 MB RSS (9.8 MB PSS); live: 263 MB RSS + 48.6 MB RSS | half |

Other rows from the same runs:

- API-key wire, first turn: 267 ms [253 to 271].
- Model call to first token on later turns: 254 ms [242 to 281].
- OpenAI-compatible wire, later turns: 13 ms.

The targets keep the issue's numbers. Row 5's live state cannot be reproduced on demand, so Phase 0 adds the lab harness, and the done-when rows use the lab number.

## Where the cost is

### 1. API-key first token: the Claude Code process start

The SDK wire starts a new Claude Code process for every turn (`streamSdk` in `providers/agent/sdk.ts`) and resumes the session from its transcript. Of the 263 ms, 254 ms passes between the model call and the first token, so the daemon's own share is about 10 ms.

A standalone script ran `@anthropic-ai/claude-agent-sdk` against the fake model, six turns, three repeats per variant. It reports later turns from prompt to request arrival, measured:

| Variant | Later turns | Holds between turns |
| --- | ---: | --- |
| `query()` per turn with `resume`, stdio MCP server (today) | 234, 250, 253 ms | nothing |
| same, no MCP server | 219 to 222 ms | nothing |
| `startup({ options: { ...turn, resume } })` right after the previous turn, prompt written on the next turn | 41, 37, 41 ms | one parked Claude Code, 182 MB RSS, plus its MCP child |
| one `query()` per conversation with streaming input | 13, 11, 12 ms | one live Claude Code, 215 MB RSS |

The process start is the cost, and the MCP child adds about 25 ms to it. The parked-process variant keeps the turn model that #2034 worried about: one process per turn, stopped and settled per turn, with the tool bridge bound per turn. It only moves the spawn and handshake to the end of the previous turn. The persistent variant is three times faster again but changes all three, and 41 ms already clears the target.

### 2. Turn start: routing roster, history read twice, repeated lookups

Wall-clock marks, median of 20 sends on the largest conversation, total 28.1 ms:

| Step | ms | Share |
| --- | ---: | ---: |
| Hand-off roster: `rosterBot` for up to 30 other bots | 5.90 | 21% |
| `compactTurn` near-window check (history read 1: 400 rows, 404 KB) | 5.04 | 18% |
| `collect` history read 2, same rows | 3.79 | 13% |
| Routing model call: provider load 1.52, fake round trip 2.58, `routable` 0.78 | 4.88 | 17% |
| Request serialized and sent, to arrival at the model | 2.40 | 9% |
| Send RPC, `runTurn`, recall, system prompt, the rest | ~6.1 | 22% |

Causes, read from the code:

- **Roster.** `rosterBot` (`conversations/route.ts`) calls `readTurnSources` only for `.instructions`. That reads `profile.md`, `facts.md`, the soul, and `listSkills(dataDir)` for each bot: the same skills folder 31 times per send, each time with `stat`, `realpath` and file reads.
- **History.** `compactTurn` and `collect` each call `listStoredMessages` on the same conversation in the same turn. Each call parses and schema-checks every row (`toStored` → `parse` → `check`). The SQL itself is 0.8 ms for the 400 rows.
- **Lookups.** `backgroundTarget` → `autoAccountsFor` → `readModelChoices` runs three times per send (`routable`, `decide`, `compactionRequest`).

A CPU profile of the same windows ranked these in the same order but overweighted JS against native work. The first prototype built on it predicted about −45% and measured −15% (24.1 ms). The marks above are what the phases use.

Prototype measured with `bench:baselines`, five runs:

- P1: `rosterBot` cached per bot.
- P2: recall attached first, then one history read shared by `compactTurn` and `collect`.
- P3: `backgroundTarget` memoized within a send.
- P4: parsed rows cached by message id and raw columns.

Turn start went from 28.4 ms to **13.1 ms [12.1 to 14.2]**, −54%. Two more five-run sets on top of the memory prototype gave 13.4 [11.2 to 14.2] and 13.5 [12.6 to 15.1]. So the target holds at the median, with no margin under load. Phase A3 adds the margin.

### 3 and 4. Daemon memory: Node's floor, V8 new space, startup modules

Idle smaps, seeded database: 155 MB RSS.

| Part | MB | What it is |
| --- | ---: | --- |
| `node` binary pages | 53.6 | Node's own code and ICU data. A bare `node` has 34 MB resident; the daemon runs more of Node (sqlite, crypto, http, undici). Shared file pages. |
| Anonymous (V8 heap) | 50.5 | 59 MB used of 107 MB reserved. New space holds 34.5 MB physical for 17.5 MB live. |
| `[heap]` (malloc) | 15.4 | SQLite, ICU, module records. |
| Libraries | 4.7 | libc, libstdc++, libm. |

The idle heap after GC is 40 MB:

- 10 MB is JS source text in big strings.
- 12.8 MB is code.
- 1,163 scripts load at start, 12.5 MB of source.
- Importing `dist/daemon/serve.js` alone adds 67.4 MB RSS and 30.5 MB heap after GC.
- Of that, `@modelcontextprotocol/client` and `/server` (each ships its own copy of the ajv provider and its `src` chunk), `yjs`, `@xterm/headless` and `yaml` are 15.6 MB of heap.
- An empty database idles at 152 MB, so idle memory does not depend on data.

Busy RSS grows because each turn allocates the 404 KB of history twice and V8 keeps the space it grew into. After 21 sends, `heapUsed` is 45.5 MB, but `heapTotal` is 111.8 MB.

Measured levers, `bench:baselines` five runs unless noted:

| Lever | Idle RSS | Busy RSS | Turn start |
| --- | ---: | ---: | ---: |
| none (baseline) | 159.6 | 222.6 | 28.4 |
| `--max-semi-space-size=1` | 136.2 [135.7 to 136.3] | 170.3 [165.7 to 175.2] | 29.4 |
| + P1 to P4 + heavy packages not loaded at start | 122.4 [122.1 to 122.9] | 137.5 [135.8 to 140.4] | 13.4 |
| + one memory-reducing GC once quiet | **114.2 [113.6 to 114.3]** | **134.4 [134.1 to 135.8]** | 14.9 [12.6 to 18.0] |

The GC runs 1 s after start, before any send. The wider turn-start range in that row came with load average 12, and Phase E's done-when checks it. The lazy-loading row was measured with a module hook that stubs the five packages (lezer cannot be stubbed: `parser.configure` runs at load). In the daemon it saved 13.8 MB idle, not the 37 MB that a standalone import suggested: zod and Node's own pages stay loaded either way.

Rejected, with numbers:

- **One minified bundle** (esbuild, 220 scripts). `heapUsed` falls from 40 to 21 MB, but source moves to malloc and external strings (`[heap]` 11 → 25 MB, external 4.6 → 11.9 MB), and RSS after GC stays at 119 MB.
- **A plain `gc()`.** It frees heap but leaves RSS unchanged (122.8 MB).
- **`v8.setFlagsFromString('--max-semi-space-size=1')` at runtime.** New space stays 8 MB; only the command-line flag gives 2 MB.

The best measured result is −28% idle and −40% busy. Reaching 80 MB idle would need the daemon to hold about 26 MB of private memory on top of Node's 54 MB of binary pages, with a core heap that is 33 MB after the levers. That needs a different runtime, so chaeyn decides (decision 1).

### 5 and 6. Process sum: Claude Code dominates

Lab, three Claude subscription conversations, process tree, five runs, median of each column (MB):

| Process | n | RSS | PSS |
| --- | ---: | ---: | ---: |
| daemon | 1 | 200.7 | 142.6 |
| `claude-agent-acp` adapter (one per account) | 1 | 143.3 | 92.3 |
| Claude Code | 3 | 607.3 | 435.7 |
| `mcp-stdio` | 3 | 145.6 | 29.4 |
| **total** | | | **692.0 [610.6 to 701.3]** |

- With `--max-semi-space-size=1` on the daemon, the adapter and `mcp-stdio`, the total is **617.4 [616.4 to 622.8]**: daemon 80.1, adapter 68.8 (measured).
- Moving the MCP server onto the ACP connection removes the `mcp-stdio` rows: −29.4 MB PSS, −48.5 MB RSS per conversation (the category, measured; the fix inferred). The pinned adapter already declares `mcpCapabilities.acp` and serves such a server to Claude Code over a local HTTP bridge with a bearer token (`dist/mcp-servers.js`).
- That leaves about 588 MB (inferred), −15%. Claude Code is 74% of it.
- `BUN_JSC_forceRAMSize` at 256 MB and 128 MB left Claude Code at 214.5 MB RSS and 135 MB anonymous in all nine runs, so its memory cannot be set from outside.
- Three live conversations mean three Claude Code processes, so row 5 and row 6 cannot halve without fewer or shorter-lived processes (decision 2).

Live, read-only:

- The daemon was 435.8 MB RSS, 383.5 MB PSS, peak `VmHWM` 809 MB after 10.5 h: 276.5 MB anonymous and 93.2 MB malloc.
- That is 2.2 times the lab daemon in `bench:procs` (200.7 MB RSS) and 2.7 times the `bench:baselines` idle daemon. The difference is state that builds up in a long-running daemon with real data, and the lab does not reproduce it.
- Attaching an inspector to the live daemon was not done: it is invasive and its heap holds secrets. Phase G finds it.
- The 16 `sh -c "cat >> …"` run-log mirrors from `packages/runner` are 27 MB PSS, about 2% of the metric. They get no phase.

## What the fixes add up to

| # | Today | After phases | Change | Target met |
| --- | ---: | ---: | ---: | --- |
| 1 | 263 ms | ~50 ms (prototype 37 to 41 ms + ~10 ms daemon; inferred) | −81% | yes |
| 2 | 28.4 ms | 13.1 ms (measured, A1 + A2); A3 adds margin | −54% | yes, at the edge |
| 3 | 159.6 MB | 114.2 MB (measured) | −28% | no: decision 1 |
| 4 | 222.6 MB | 134.4 MB (measured) | −40% | no: decision 1 |
| 5 | 692.0 MB lab | ~588 MB (617.4 measured − 29.4 `mcp-stdio`; inferred) | −15% | no: decision 2; live daemon growth (Phase G) not counted |
| 6 | 250.5 MB RSS | 202 MB RSS (inferred) | −19% | no: decision 2 |

## Decisions for chaeyn

1. **Daemon memory floor.** Accept idle ≤ 115 MB and busy ≤ 135 MB as the new guarded targets (−28% and −40%). Halving needs a daemon that is not one Node process with this module set, which is out of scope here. Recommended: accept.
2. **Claude Code processes.** Per-process memory is fixed by Claude Code (measured above). The options:
   - (a) Accept −19% per conversation from removing `mcp-stdio`.
   - (b) Close a live subscription process after 60 s idle instead of at the cache TTL (5 minutes, or 1 hour with the 1-hour cache). A turn after that pays the cold start again: 285 ms instead of 27 ms in the 2027-01 report (not re-measured here).
   - (c) Lower `MAX_LIVE` from 6 to 3.

   Recommended: (a). (b) and (c) trade first-token time for memory, which runs against the latency half of this issue.
3. **Parked SDK process.** Phase B holds one parked Claude Code (about 182 MB RSS, plus its MCP child until Phase F2) per API-key conversation for its cache window. Recommended: count parked processes against `MAX_LIVE` with the subscription pool, and close the oldest first.
4. **Routing on the first-token path.** Every send to a main conversation of a bot with other live bots waits for the hand-off routing model call before the main request. With the fake model this is 2.6 ms; with a real model it is the routing model's whole latency. Phase A3 overlaps it without changing behaviour. Skipping routing for short sends would change behaviour and is not proposed.

No ADR: every phase keeps the current architecture, and each runtime flag stays inside the process it tunes.

## Phases

Each phase is one PR. A1, A2, B, C, D, E, F1 and G touch different files and can run in parallel. A3 needs A1 and A2. F2 needs B. Every phase runs `npm run check`. Measured Done-when numbers use this spec's machine and harnesses, five runs, median, and the PR body gives the median and range.

### Phase 0. Harnesses

Two additions under `apps/server/bench/`, with their tests next to them (`*.test.mjs`, as `baselines.test.mjs` does):

- **`procs.mjs`** (`npm run bench:procs -w @chaeyn/classify-server -- --conversations 3 --json <file>`):
  - Starts the built daemon with the fake model, `CLAUDE_CODE_OAUTH_TOKEN=bench-not-a-token` and `ANTHROPIC_BASE_URL` set as `ttft.mjs` does.
  - Adds one Claude subscription account, creates N bots, sends two turns to each, and waits 3 s.
  - Sums `VmRSS` and `Pss` of the daemon's process tree by category: daemon, adapter, Claude Code, `mcp-stdio`, other.
  - Reuses one engines folder across runs through `--home`, so the adapter installs once.
  - Test: the categorizer on synthetic `/proc` rows, and argument parsing.
- **`baselines.mjs --marks`**:
  - Starts the daemon with `MARU_BENCH_MARKS=1`. With it set, the daemon writes one JSON line per mark to stderr at the ten points in [section 2](#2-turn-start-routing-roster-history-read-twice-repeated-lookups).
  - Prints the median step table.
  - The marks are one exported `benchMark(label)` in `apps/server/src/bench-marks.ts` that is a no-op unless the variable is set.
  - Test: the step table from a recorded stderr fixture.

Done when: both run on main and reproduce this spec's baseline within its ranges (`bench:procs` total PSS within 610 to 702 MB; marks total within 25 to 31 ms).

### Phase A1. Hand-off roster reads only what it uses

- `rosterBot` reads `instructions.md` through a new `readBotInstructions(dataDir, botId)` in `bots/files.ts`, not `readTurnSources`.
- The result is cached in `conversations/route.ts` per bot id, keyed by the bot row's `updated_at` and the `mtimeMs` of `instructions.md` and the soul file. One `statSync` per bot per send validates an entry.
- `liveBots` runs once per `decide`.

Done when:

- Marks: roster step ≤ 0.5 ms.
- `bench:baselines` turn start ≤ 23.5 ms (inferred from the marks: 28.4 − 5.4).
- Tests in `conversations/route.test.ts`:
  - Editing a bot's `instructions.md` changes its roster scope on the next send.
  - Renaming a bot changes its roster name.
  - A deleted bot leaves the roster.

### Phase A2. One history read per turn

In `loop/engine.ts` `collect`:

- `attachRecall` runs before the compaction check.
- `compactTurn` takes the rows it read. When it does not fold, it returns them, and `collect` uses them as `rows`.
- When it folds, `collect` reads again after the fold, as today.

`conversations/messages.ts` keeps a parse cache:

- Keyed by message id, holding the raw column values and the `StoredMessage`.
- A row whose columns all match its entry reuses the entry.
- Capped at the 8 most recently read conversations.

`compact.ts` `rowTokens` memoizes per `StoredMessage` object.

`backgroundTarget` is computed once per send and passed down: `routable` puts it in `Held` for `decide`, and the turn's active state carries it to `compactionRequest`.

Done when:

- Marks: history steps total ≤ 2.5 ms.
- `bench:baselines` turn start ≤ 24 ms on its own, and ≤ 13.4 ms on main with A1.
- Tests:
  - A recall note is in the model request of the turn that attached it.
  - An edited message (`replaced_by`) and an updated step row are re-parsed.
  - A fold still re-reads.
  - The parse cache drops the ninth conversation.

### Phase A3. Overlap routing with the main request's preparation

Only if turn start on main after A1 and A2 is above 12.0 ms.

- `decide` starts `checkRoute`, then builds the main turn's request (history, system, tools) while the routing call is in flight. It sends the main request only after the route says `keep`.
- Preparation must not write: recall is computed during the overlap and written at launch.
- A `split` drops the prepared request.

Done when:

- `bench:baselines` turn start ≤ 12.0 ms.
- Tests:
  - A `split` route sends no main request.
  - A `keep` route sends exactly one, with the recall written.
  - A stop during routing sends nothing.

### Phase B. Park the next SDK turn's process

In `providers/agent/sdk.ts` and `sdk-sessions.ts`:

- When a turn ends `answered` with a conversation, call `sdk.startup({ options })` with the options the next resume would use: same `cwd`, `env`, `model`, `systemPrompt`, `mcpServers`, and `resume: <session id>`.
- Keep the resulting `WarmQuery` in the `SdkSession`.
- The MCP bridge socket is opened at park time. Its request handler reads the current turn's `callOptions` from a mutable binding that `streamSdk` sets on claim and clears on settle.
- On the next turn, when `claimSession` returns `resume` from the parked session and its account, `cwd`, model (another id of the same catalog model matches), system digest and TTL match, `streamSdk` calls `warm.query(promptInput(...))` instead of `sdk.query`. Otherwise it closes the parked process and starts cold.
- Parked processes:
  - count toward `MAX_LIVE` (decision 3);
  - close when the session is dropped, forgotten (`forgetSdkSessions`), idle past its cache TTL, or the account changes;
  - close on daemon stop.
- A parked process that died falls back to a cold start in the same turn.

Done when:

- `bench:ttft --wire sdk` later turns ≤ 132 ms, expected ~50 ms.
- First turn within +10% of 267 ms.
- `sdk.test.ts` and `sdk-session.test.ts`, with the fake SDK:
  - A second turn claims the parked process.
  - A model change, system change, account change or edited history closes it and starts cold.
  - A stop during a claimed turn interrupts it.
  - A dead parked process falls back.
  - Tool calls in a claimed turn reach that turn's `runTool`.
  - TTL expiry closes the process.

Closes #2034.

### Phase C. Smaller V8 new space for Maru's Node processes

- `cli/run.ts`: for `serve`, when `process.execve` exists and `process.execArgv` lacks `--max-semi-space-size`, re-exec with `--max-semi-space-size=1` prepended. It keeps the PID, so systemd and launchd units are unchanged.
- Platforms without `execve` (Windows): the service writer in `service/install.ts` adds the flag to its arguments.
- `providers/agent/pool.ts` and `sdk.ts`: the adapter and `mcp-stdio` start with the flag when their command is `process.execPath`.

Done when:

- `bench:baselines` idle ≤ 140 MB and busy ≤ 178 MB, with turn start not above baseline +10%.
- `bench:procs` adapter PSS ≤ 72 MB and daemon PSS ≤ 90 MB.
- Tests:
  - `run.test.ts`: re-exec happens once, not again when the flag is present, and passes argv and env through.
  - The Windows unit contains the flag.

### Phase D. Load heavy packages at first use

Turn the static imports of these packages into `await import()` at the first call:

- `@modelcontextprotocol/client` and `/server`: `connectors/client.ts`, `connectors/oauth.ts`, `vault/mcp/*`, `desktop/mcp.ts`.
- `yjs`: `documents/*`, `db/document-addresses.ts`, `vault/note.ts`, `cli/artifact-body.ts`.
- `@xterm/headless`: `terminal/screen.ts`.
- `yaml`.

Types stay `import type`. Add `apps/server/src/startup-imports.test.ts`: it starts `serve` with `--import` of a `module.registerHooks` resolve hook that records every resolved URL, and fails when any of these packages resolved before the first request.

Done when:

- `bench:baselines` idle ≤ 147 MB on its own (159.6 − 13.8 measured with stubs, rounded up).
- Turn start not worse.
- The first `conversation.read` of a document and the first connector call each stay within +20% of today in `bench:large`.

### Phase E. One memory-reducing GC when the daemon goes quiet

In a new `daemon/quiet-gc.ts`:

- Set `--expose-gc` at startup through `v8.setFlagsFromString` and get `gc` from `vm.runInNewContext("gc")`.
- Run `gc({ type: "major", execution: "sync", flavor: "last-resort" })`:
  - once, 1 s after `listening`;
  - then once each time no turn, RPC or stream has run for 10 s, at most once per quiet period.
- Log the pause.

Done when:

- `bench:baselines` idle ≤ 116 MB with C and D on main (measured 114.2).
- The logged pause is ≤ 50 ms on the seeded database.
- Tests (fake clock): no GC during activity, one GC per quiet period, none while a stream is open.

### Phase F1. Claude subscription MCP over ACP

`pool.ts` `session/new` declares `{ type: "acp", name: "maru", serverId: <per live session> }` instead of the `mcp-stdio` command. The daemon's ACP peer then answers `mcp/message` requests `{ serverId, requestId, method, params }`:

- It routes them to `mcpRequest(holder.live, method, params)` and returns the outcome carrier that `@agentclientprotocol/sdk` `parseMcpOutcome` accepts.
- It handles the MCP 2026-07-28 `server/discover` that Claude Code sends first, per the adapter's note in `mcp-servers.js`.
- The per-session socket and its server go away for this wire.

Done when:

- `bench:procs` shows no `mcp-stdio` process and total PSS ≤ 595 MB with C on main.
- `bench:ttft --wire subscription` later turns not above +10% of the same harness on main, measured first in the PR (the 2027-01 report had 27 ms).
- Tests:
  - A tool call through `mcp/message` reaches the right live session.
  - Two sessions on one adapter do not cross.
  - An unknown `serverId` returns an MCP error.
  - A closed session's requests fail.

### Phase F2. SDK turns use an in-process MCP server

After B. `sdk.ts` passes `createSdkMcpServer` from the loaded SDK in `mcpServers` (`type: "sdk"`), and deletes the bridge socket and the `mcp-stdio` child for this wire.

Done when:

- `bench:ttft --wire sdk` first turn ≤ 245 ms (the 25 ms MCP share).
- No `mcp-stdio` in the tree of an API-key turn.
- The B tests pass unchanged.

### Phase G. Find the live daemon's growth

The live daemon holds 2.2 times the lab daemon's memory. In `daemon/serve.ts`, every 10 minutes, log one `memory` line:

- the V8 heap space sizes, `external` and `arrayBuffers`;
- the counts held by the daemon's in-memory maps: live conversations, terminal emulators, Connect sessions, open Yjs documents, pool entries, parse-cache entries, and SDK sessions.

Add `bench/soak.mjs`:

- 2,000 turns across 40 bots, with document edits, terminal viewer open and close, and Connect sessions.
- It logs the same line, so growth can be reproduced without the live daemon.

Done when:

- A report in `docs/perf/2027-01-server-2.md` names what holds the extra memory, from the soak, or from chaeyn's live log lines if the soak does not grow.
- A follow-up issue holds the fix with its measured size.
- Tests: the memory line's shape, and that the logger stops on daemon stop.

### Phase H. Report and guards

After the phases chaeyn approves:

- `perf/baselines.json` lowers the server rows to the new medians, with the same margins.
- `docs/perf/2027-01-server-2.md` records before and after for all six rows.

Done when: `npm run check:perf` passes on main with the new rows. #2044 closes with the decisions recorded.

## Risks

- **`startup()` is unstable API.** `startup()` is not marked `@alpha` in SDK 0.3.326, but `prewarm()` is, and both may change with an adapter bump. Phase B keeps the cold path, and the parked path falls back on any error from `startup`.
- **Parked processes add memory.** Decision 3 bounds them with `MAX_LIVE`.
- **`process.execve` is experimental in Node 24.** A failed re-exec logs and continues without the flag.
- **MCP 2026-07-28 over the HTTP bridge is new to the daemon.** F1 keeps the stdio path behind a switch until `bench:ttft --wire subscription` and `bench:procs` pass with a real Claude Code.
- **The parse cache trades memory for time.** 8 conversations of history (the largest is 404 KB of rows) is a few MB. Phase G's memory line counts its entries.
- **Lazy imports move cost to the first use.** Phase D's done-when bounds the first document read and the first connector call.
- **Load noise.** The host ran other jobs at load average 4 to 12. Turn-start ranges were 2 to 3 ms wide, so A2's 13.4 ms bound is checked on five runs, and A3 exists for the margin.
