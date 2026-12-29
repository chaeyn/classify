import {
  FeatureMissingError,
  MEMORY_EXTERNAL_KINDS,
  MEMORY_KEEP_DAYS_MAX,
  MEMORY_KINDS,
  MEMORY_RECALL_SCOPES,
  MEMORY_RETENTIONS,
  MEMORY_RETIRE_REASONS,
  MEMORY_SCOPE_KINDS,
  MEMORY_STATUSES,
  MEMORY_SUBJECT_RE,
  MEMORY_SUMMARY_CAP,
  MEMORY_DETAIL_CAP,
  MEMORY_TAGS_CAP,
  type MemoryExportTarget,
  type MemoryExternalHit,
  type MemoryExternalKind,
  type MemoryExternalSource,
  type MemoryKind,
  type MemoryRecord,
  type MemoryRecordSummary,
  type MemoryRecallScope,
  type MemoryRetention,
  type MemoryRetireReason,
  type MemoryScopeKind,
  type MemoryStatus,
  type MethodName,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { normalizeExternalPattern } from "../memory/external.js";
import { resolveProjectIdentity } from "../memory/project-identity.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";
import type { CliResult, RunOptions } from "./run.js";

export type MemoryArgs =
  | { readonly action: "recall"; readonly query: string; readonly scope?: MemoryRecallScope; readonly kind?: MemoryKind; readonly limit?: number }
  | { readonly action: "read"; readonly id: string }
  | {
      readonly action: "save";
      readonly summary: string;
      readonly kind?: MemoryKind;
      readonly scope?: MemoryScopeKind;
      readonly scopeRef?: string;
      readonly subject?: string;
      readonly tags?: readonly string[];
      readonly retention?: MemoryRetention;
      readonly detail?: string;
      readonly replaces?: string;
      readonly pin?: true;
      readonly expiresDays?: number;
    }
  | {
      readonly action: "correct";
      readonly id: string;
      readonly summary?: string;
      readonly subject?: string;
      readonly tags?: readonly string[];
      readonly detail?: string;
      readonly kind?: MemoryKind;
      readonly retention?: MemoryRetention;
      readonly scope?: MemoryScopeKind;
      readonly scopeRef?: string;
      readonly pin?: true;
    }
  | { readonly action: "retire"; readonly id: string; readonly reason: MemoryRetireReason }
  | { readonly action: "restore"; readonly id: string }
  | { readonly action: "approve"; readonly id: string }
  | { readonly action: "reject"; readonly id: string }
  | {
      readonly action: "list";
      readonly scope?: MemoryScopeKind;
      readonly scopeRef?: string;
      readonly status?: MemoryStatus;
      readonly kind?: MemoryKind;
      readonly limit?: number;
      readonly cursor?: string;
    }
  | { readonly action: "status" }
  | { readonly action: "diagnose"; readonly query?: string; readonly id?: string; readonly turn?: string }
  | { readonly action: "reindex" }
  | {
      readonly action: "source-add";
      readonly kind: MemoryExternalKind;
      readonly device: string;
      readonly path: string;
      readonly label?: string;
      readonly include?: readonly string[];
      readonly exclude?: readonly string[];
    }
  | { readonly action: "source-list" }
  | { readonly action: "source-remove"; readonly id: string }
  | { readonly action: "source-sync"; readonly id?: string }
  | { readonly action: "export-add"; readonly device: string; readonly to: string; readonly label?: string }
  | { readonly action: "export-list" }
  | { readonly action: "export-run"; readonly id?: string }
  | { readonly action: "export-remove"; readonly id: string }
  | { readonly action: "consolidate-run"; readonly dryRun?: true }
  | { readonly action: "consolidate-status" }
  | { readonly action: "consolidate-log"; readonly date?: string; readonly runId?: string }
  | { readonly action: "consolidate-undo"; readonly runId: string }
  | { readonly action: "settings-get" }
  | { readonly action: "settings-set"; readonly auto?: boolean; readonly keepDays?: number | null };

export const MEMORY_USAGE = `  memory recall <query> [--scope global|bot|team|project|all] [--kind <kind>] [--limit <1-10>]
                                       search stored memory
  memory read <id>                     show one memory record with its detail
  memory save <summary> [--kind <kind>] [--scope <scope>] [--scope-ref <ref>] [--subject <slug>]
               [--tags a,b] [--retention durable|standard|volatile] [--replaces <id>]
               [--detail <text>] [--pin] [--expires-days <1-7>]
                                       save a fact, decision, preference, procedure, or episode
  memory correct <id> [summary] [--tags a,b] [--subject <slug>] [--detail <text>] [--kind <kind>]
                 [--retention <retention>] [--scope <scope>] [--scope-ref <ref>] [--pin]
                                       supersede a record with a corrected successor
  memory retire <id> --reason no_longer_true|superseded|user_asked
                                       retire a record
  memory restore <id>                  restore a retired or expired record
  memory approve <id>                  approve a pending review record
  memory reject <id>                   reject a pending review record
  memory list [--scope <scope>] [--scope-ref <ref>] [--status <status>] [--kind <kind>]
              [--limit <1-200>] [--cursor <cursor>]
                                       list stored memory records
  memory status                        count memory by status and scope
  memory diagnose [--query <text>] [--id <record_id>] [--turn <turn_id>]
                                       explain how far a memory recall got
  memory reindex                       rebuild the index and import or mirror files
  memory source add aside|obsidian|folder|file --device <device> --path <dir> [--label <name>]
                [--include <rel>]... [--exclude <rel>]...
                                       connect a read-only external memory folder on a device
  memory source list                   list external memory sources
  memory source remove <id>            remove a source and its indexed chunks
  memory source sync [<id>]            sync one or all sources now
  memory export add --device <device> --to <dir> [--label <name>]
                                       export active memory to a read-only folder on a device
  memory export list                   list memory export targets
  memory export run [<id>]             export one or all targets now
  memory export remove <id>            stop exporting to a target; files stay in place
  memory consolidate run [--dry-run]
                                       consolidate memory now; --dry-run prints proposed changes
  memory consolidate status            show the last consolidation run and pending items
  memory consolidate log [--date YYYY-MM-DD] [--run <run-id>]
                                       print the stored consolidation log
  memory consolidate undo <run-id>     reverse the changes of a consolidation run
  memory settings get                  show memory generation and retention settings
  memory settings set [--auto on|off] [--keep-days <days|off>]
                                       change memory generation and retention settings
`;

const ACTIONS =
  "usage: classify memory recall | read | save | correct | retire | restore | approve | reject | list | status | diagnose | reindex | source add | source list | source remove | source sync | export add | export list | export run | export remove | consolidate run | consolidate status | consolidate log | consolidate undo | settings get | settings set";

const KIND_LIST = MEMORY_KINDS.join("|");
const SCOPE_LIST = MEMORY_SCOPE_KINDS.join("|");
const RETENTION_LIST = MEMORY_RETENTIONS.join("|");
const STATUS_LIST = MEMORY_STATUSES.join("|");
const REASON_LIST = MEMORY_RETIRE_REASONS.join("|");
const RECALL_SCOPE_LIST = MEMORY_RECALL_SCOPES.join("|");

export function parseMemoryArgs(argv: readonly string[]): MemoryArgs {
  const [action, ...rest] = argv;
  if (action === "recall") return parseRecall(rest);
  if (action === "read") return { action: "read", id: singleId(rest, "usage: classify memory read <id>") };
  if (action === "save") return parseSave(rest);
  if (action === "correct") return parseCorrect(rest);
  if (action === "retire") return parseRetire(rest);
  if (action === "restore") return { action: "restore", id: singleId(rest, "usage: classify memory restore <id>") };
  if (action === "approve") return { action: "approve", id: singleId(rest, "usage: classify memory approve <id>") };
  if (action === "reject") return { action: "reject", id: singleId(rest, "usage: classify memory reject <id>") };
  if (action === "list") return parseList(rest);
  if (action === "status") {
    if (rest.length > 0) throw new UsageError("usage: classify memory status");
    return { action: "status" };
  }
  if (action === "diagnose") return parseDiagnose(rest);
  if (action === "reindex") {
    if (rest.length > 0) throw new UsageError("usage: classify memory reindex");
    return { action: "reindex" };
  }
  if (action === "source") return parseSource(rest);
  if (action === "export") return parseExport(rest);
  if (action === "consolidate") return parseConsolidate(rest);
  if (action === "settings") return parseSettings(rest);
  throw new UsageError(ACTIONS);
}

const SOURCE_ADD_USAGE =
  "usage: classify memory source add aside|obsidian|folder|file --device <device> --path <dir> [--label <name>] [--include <rel>]... [--exclude <rel>]...";
const SOURCE_REMOVE_USAGE = "usage: classify memory source remove <id>";
const SOURCE_SYNC_USAGE = "usage: classify memory source sync [<id>]";
const SOURCE_LIST_USAGE = "usage: classify memory source list";

function parseSource(argv: readonly string[]): MemoryArgs {
  const [subcommand, ...rest] = argv;
  if (subcommand === "add") return parseSourceAdd(rest);
  if (subcommand === "list") {
    if (rest.length > 0) throw new UsageError(SOURCE_LIST_USAGE);
    return { action: "source-list" };
  }
  if (subcommand === "remove") {
    return { action: "source-remove", id: singleId(rest, SOURCE_REMOVE_USAGE) };
  }
  if (subcommand === "sync") {
    if (rest.length === 0) return { action: "source-sync" };
    const id = rest[0];
    if (rest.length !== 1 || id === undefined || id.startsWith("-")) throw new UsageError(SOURCE_SYNC_USAGE);
    return { action: "source-sync", id };
  }
  throw new UsageError("usage: classify memory source add aside|obsidian|folder|file | list | remove <id> | sync [<id>]");
}

function parseSourceAdd(argv: readonly string[]): MemoryArgs {
  const flags = readFlags(argv, {
    usage: SOURCE_ADD_USAGE,
    valueFlags: ["device", "path", "label", "include", "exclude"],
    booleanFlags: [],
    repeatableFlags: ["include", "exclude"],
  });
  const kindValue = flags.words[0];
  if (flags.words.length !== 1 || kindValue === undefined || !(MEMORY_EXTERNAL_KINDS as readonly string[]).includes(kindValue)) {
    throw new UsageError(SOURCE_ADD_USAGE);
  }
  const kind = kindValue as MemoryExternalKind;
  const device = optionalFlag(flags, "device");
  const path = optionalFlag(flags, "path");
  if (device === undefined || path === undefined || path.length === 0) throw new UsageError(SOURCE_ADD_USAGE);
  const label = optionalFlag(flags, "label");
  if (label !== undefined && (label.trim().length === 0 || label.length > 128)) {
    throw new UsageError("--label must be 1 to 128 characters");
  }
  const include = externalPatternFlags(flags, "include");
  const exclude = externalPatternFlags(flags, "exclude");
  return {
    action: "source-add",
    kind,
    device,
    path,
    ...(label === undefined ? {} : { label }),
    ...(include === undefined ? {} : { include }),
    ...(exclude === undefined ? {} : { exclude }),
  };
}

const EXPORT_ADD_USAGE =
  "usage: classify memory export add --device <device> --to <dir> [--label <name>]";
const EXPORT_LIST_USAGE = "usage: classify memory export list";
const EXPORT_RUN_USAGE = "usage: classify memory export run [<id>]";
const EXPORT_REMOVE_USAGE = "usage: classify memory export remove <id>";

function parseExport(argv: readonly string[]): MemoryArgs {
  const [subcommand, ...rest] = argv;
  if (subcommand === "add") return parseExportAdd(rest);
  if (subcommand === "list") {
    if (rest.length > 0) throw new UsageError(EXPORT_LIST_USAGE);
    return { action: "export-list" };
  }
  if (subcommand === "run") {
    if (rest.length === 0) return { action: "export-run" };
    const id = rest[0];
    if (rest.length !== 1 || id === undefined || id.startsWith("-")) throw new UsageError(EXPORT_RUN_USAGE);
    return { action: "export-run", id };
  }
  if (subcommand === "remove") {
    return { action: "export-remove", id: singleId(rest, EXPORT_REMOVE_USAGE) };
  }
  throw new UsageError("usage: classify memory export add | list | run [<id>] | remove <id>");
}

const CONSOLIDATE_USAGE =
  "usage: classify memory consolidate run [--dry-run] | status | log [--date YYYY-MM-DD] [--run <run-id>] | undo <run-id>";
const CONSOLIDATE_RUN_USAGE = "usage: classify memory consolidate run [--dry-run]";
const CONSOLIDATE_STATUS_USAGE = "usage: classify memory consolidate status";
const CONSOLIDATE_LOG_USAGE = "usage: classify memory consolidate log [--date YYYY-MM-DD] [--run <run-id>]";
const CONSOLIDATE_UNDO_USAGE = "usage: classify memory consolidate undo <run-id>";

function parseConsolidate(argv: readonly string[]): MemoryArgs {
  const [subcommand, ...rest] = argv;
  if (subcommand === "run") {
    const flags = readFlags(rest, {
      usage: CONSOLIDATE_RUN_USAGE,
      valueFlags: [],
      booleanFlags: ["dry-run"],
      repeatableFlags: [],
    });
    if (flags.words.length !== 0) throw new UsageError(CONSOLIDATE_RUN_USAGE);
    return { action: "consolidate-run", ...(flags.booleans.has("dry-run") ? { dryRun: true as const } : {}) };
  }
  if (subcommand === "status") {
    if (rest.length !== 0) throw new UsageError(CONSOLIDATE_STATUS_USAGE);
    return { action: "consolidate-status" };
  }
  if (subcommand === "log") {
    const flags = readFlags(rest, {
      usage: CONSOLIDATE_LOG_USAGE,
      valueFlags: ["date", "run"],
      booleanFlags: [],
      repeatableFlags: [],
    });
    if (flags.words.length !== 0) throw new UsageError(CONSOLIDATE_LOG_USAGE);
    const date = optionalFlag(flags, "date");
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new UsageError(CONSOLIDATE_LOG_USAGE);
    }
    const runId = optionalFlag(flags, "run");
    if (runId !== undefined && runId.trim().length === 0) throw new UsageError(CONSOLIDATE_LOG_USAGE);
    return {
      action: "consolidate-log",
      ...(date === undefined ? {} : { date }),
      ...(runId === undefined ? {} : { runId }),
    };
  }
  if (subcommand === "undo") {
    return { action: "consolidate-undo", runId: singleId(rest, CONSOLIDATE_UNDO_USAGE) };
  }
  throw new UsageError(CONSOLIDATE_USAGE);
}

const SETTINGS_USAGE =
  "usage: classify memory settings get | settings set [--auto on|off] [--keep-days <days|off>]";
const SETTINGS_GET_USAGE = "usage: classify memory settings get";
const SETTINGS_SET_USAGE = "usage: classify memory settings set [--auto on|off] [--keep-days <days|off>]";

function parseSettings(argv: readonly string[]): MemoryArgs {
  const [subcommand, ...rest] = argv;
  if (subcommand === "get") {
    if (rest.length !== 0) throw new UsageError(SETTINGS_GET_USAGE);
    return { action: "settings-get" };
  }
  if (subcommand === "set") {
    const flags = readFlags(rest, {
      usage: SETTINGS_SET_USAGE,
      valueFlags: ["auto", "keep-days"],
      booleanFlags: [],
      repeatableFlags: [],
    });
    if (flags.words.length !== 0) throw new UsageError(SETTINGS_SET_USAGE);
    const autoRaw = optionalFlag(flags, "auto");
    if (autoRaw !== undefined && autoRaw !== "on" && autoRaw !== "off") {
      throw new UsageError("--auto must be on or off");
    }
    const keepRaw = optionalFlag(flags, "keep-days");
    let keepDays: number | null | undefined;
    if (keepRaw !== undefined) {
      if (keepRaw === "off") {
        keepDays = null;
      } else {
        if (!/^[0-9]+$/.test(keepRaw)) throw new UsageError(`--keep-days must be a whole number from 1 to ${String(MEMORY_KEEP_DAYS_MAX)}, or off`);
        const value = Number(keepRaw);
        if (!Number.isSafeInteger(value) || value < 1 || value > MEMORY_KEEP_DAYS_MAX) {
          throw new UsageError(`--keep-days must be a whole number from 1 to ${String(MEMORY_KEEP_DAYS_MAX)}, or off`);
        }
        keepDays = value;
      }
    }
    if (autoRaw === undefined && keepDays === undefined) throw new UsageError(SETTINGS_SET_USAGE);
    return {
      action: "settings-set",
      ...(autoRaw === undefined ? {} : { auto: autoRaw === "on" }),
      ...(keepDays === undefined ? {} : { keepDays }),
    };
  }
  throw new UsageError(SETTINGS_USAGE);
}

function parseExportAdd(argv: readonly string[]): MemoryArgs {
  const flags = readFlags(argv, {
    usage: EXPORT_ADD_USAGE,
    valueFlags: ["device", "to", "label"],
    booleanFlags: [],
    repeatableFlags: [],
  });
  if (flags.words.length !== 0) throw new UsageError(EXPORT_ADD_USAGE);
  const device = optionalFlag(flags, "device");
  const to = optionalFlag(flags, "to");
  if (device === undefined || to === undefined || to.length === 0) throw new UsageError(EXPORT_ADD_USAGE);
  const label = optionalFlag(flags, "label");
  if (label !== undefined && (label.trim().length === 0 || label.length > 128)) {
    throw new UsageError("--label must be 1 to 128 characters");
  }
  return {
    action: "export-add",
    device,
    to,
    ...(label === undefined ? {} : { label }),
  };
}

function externalPatternFlags(flags: ReadFlags, name: "include" | "exclude"): readonly string[] | undefined {
  const values = listFlag(flags, name);
  if (values === undefined) return undefined;
  for (const value of values) {
    if (normalizeExternalPattern(value, true) === null) {
      throw new UsageError(`--${name} paths must be relative to the source folder`);
    }
  }
  return values;
}

function parseRecall(argv: readonly string[]): MemoryArgs {
  const usage = `usage: classify memory recall <query> [--scope ${RECALL_SCOPE_LIST}] [--kind ${KIND_LIST}] [--limit <1-10>]`;
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["scope", "kind", "limit"],
    booleanFlags: [],
    repeatableFlags: [],
  });
  const query = flags.words.join(" ").trim();
  if (query.length === 0) throw new UsageError(usage);
  const scope = optionalEnum(flags, "scope", MEMORY_RECALL_SCOPES, `--scope must be one of ${RECALL_SCOPE_LIST}`);
  const kind = optionalEnum(flags, "kind", MEMORY_KINDS, `--kind must be one of ${KIND_LIST}`);
  const limit = optionalInteger(flags, "limit", 1, 10, "--limit must be a whole number from 1 to 10");
  return {
    action: "recall",
    query,
    ...(scope === undefined ? {} : { scope }),
    ...(kind === undefined ? {} : { kind }),
    ...(limit === undefined ? {} : { limit }),
  };
}

function parseSave(argv: readonly string[]): MemoryArgs {
  const usage = `usage: classify memory save <summary> [--kind ${KIND_LIST}] [--scope ${SCOPE_LIST}] [--scope-ref <ref>] [--subject <slug>] [--tags a,b] [--retention ${RETENTION_LIST}] [--replaces <id>] [--detail <text>] [--pin] [--expires-days <1-7>]`;
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["kind", "scope", "scope-ref", "subject", "tags", "retention", "replaces", "detail", "expires-days"],
    booleanFlags: ["pin"],
    repeatableFlags: [],
  });
  const summary = flags.words.join(" ").trim();
  if (summary.length === 0) throw new UsageError(usage);
  if (summary.length > MEMORY_SUMMARY_CAP) throw new UsageError(`the summary is at most ${String(MEMORY_SUMMARY_CAP)} characters`);
  const kind = optionalEnum(flags, "kind", MEMORY_KINDS, `--kind must be one of ${KIND_LIST}`);
  const scope = optionalEnum(flags, "scope", MEMORY_SCOPE_KINDS, `--scope must be one of ${SCOPE_LIST}`);
  const scopeRef = optionalFlag(flags, "scope-ref");
  const subject = optionalSubject(flags);
  const tags = optionalTags(flags);
  const retention = optionalEnum(flags, "retention", MEMORY_RETENTIONS, `--retention must be one of ${RETENTION_LIST}`);
  const replaces = optionalFlag(flags, "replaces");
  const detail = optionalDetail(flags);
  const expiresDays = optionalInteger(flags, "expires-days", 1, 7, "--expires-days must be a whole number from 1 to 7");
  return {
    action: "save",
    summary,
    ...(kind === undefined ? {} : { kind }),
    ...(scope === undefined ? {} : { scope }),
    ...(scopeRef === undefined ? {} : { scopeRef }),
    ...(subject === undefined ? {} : { subject }),
    ...(tags === undefined ? {} : { tags }),
    ...(retention === undefined ? {} : { retention }),
    ...(replaces === undefined ? {} : { replaces }),
    ...(detail === undefined ? {} : { detail }),
    ...(expiresDays === undefined ? {} : { expiresDays }),
    ...(flags.booleans.has("pin") ? { pin: true as const } : {}),
  };
}

function parseCorrect(argv: readonly string[]): MemoryArgs {
  const usage = `usage: classify memory correct <id> [summary] [--tags a,b] [--subject <slug>] [--detail <text>] [--kind ${KIND_LIST}] [--retention ${RETENTION_LIST}] [--scope ${SCOPE_LIST}] [--scope-ref <ref>] [--pin]`;
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["tags", "subject", "detail", "kind", "retention", "scope", "scope-ref"],
    booleanFlags: ["pin"],
    repeatableFlags: [],
  });
  const id = flags.words[0];
  if (id === undefined || id.length === 0) throw new UsageError(usage);
  const summary = flags.words.slice(1).join(" ").trim();
  if (summary.length > MEMORY_SUMMARY_CAP) throw new UsageError(`the summary is at most ${String(MEMORY_SUMMARY_CAP)} characters`);
  const subject = optionalSubject(flags);
  const tags = optionalTags(flags);
  const detail = optionalDetail(flags);
  const kind = optionalEnum(flags, "kind", MEMORY_KINDS, `--kind must be one of ${KIND_LIST}`);
  const retention = optionalEnum(flags, "retention", MEMORY_RETENTIONS, `--retention must be one of ${RETENTION_LIST}`);
  const scope = optionalEnum(flags, "scope", MEMORY_SCOPE_KINDS, `--scope must be one of ${SCOPE_LIST}`);
  const scopeRef = optionalFlag(flags, "scope-ref");
  const pin = flags.booleans.has("pin");
  if (
    summary.length === 0 &&
    subject === undefined &&
    tags === undefined &&
    detail === undefined &&
    kind === undefined &&
    retention === undefined &&
    scope === undefined &&
    scopeRef === undefined &&
    !pin
  ) {
    throw new UsageError("classify memory correct needs a summary or one change option");
  }
  return {
    action: "correct",
    id,
    ...(summary.length === 0 ? {} : { summary }),
    ...(subject === undefined ? {} : { subject }),
    ...(tags === undefined ? {} : { tags }),
    ...(detail === undefined ? {} : { detail }),
    ...(kind === undefined ? {} : { kind }),
    ...(retention === undefined ? {} : { retention }),
    ...(scope === undefined ? {} : { scope }),
    ...(scopeRef === undefined ? {} : { scopeRef }),
    ...(pin ? { pin: true as const } : {}),
  };
}

function parseRetire(argv: readonly string[]): MemoryArgs {
  const usage = `usage: classify memory retire <id> --reason ${REASON_LIST}`;
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["reason"],
    booleanFlags: [],
    repeatableFlags: [],
  });
  if (flags.words.length !== 1) throw new UsageError(usage);
  const id = flags.words[0];
  if (id === undefined) throw new UsageError(usage);
  const reason = optionalEnum(flags, "reason", MEMORY_RETIRE_REASONS, `--reason must be one of ${REASON_LIST}`);
  if (reason === undefined) throw new UsageError(usage);
  return { action: "retire", id, reason };
}

function parseList(argv: readonly string[]): MemoryArgs {
  const usage = `usage: classify memory list [--scope ${SCOPE_LIST}] [--scope-ref <ref>] [--status ${STATUS_LIST}] [--kind ${KIND_LIST}] [--limit <1-200>] [--cursor <cursor>]`;
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["scope", "scope-ref", "status", "kind", "limit", "cursor"],
    booleanFlags: [],
    repeatableFlags: [],
  });
  if (flags.words.length > 0) throw new UsageError(usage);
  const scope = optionalEnum(flags, "scope", MEMORY_SCOPE_KINDS, `--scope must be one of ${SCOPE_LIST}`);
  const scopeRef = optionalFlag(flags, "scope-ref");
  const status = optionalEnum(flags, "status", MEMORY_STATUSES, `--status must be one of ${STATUS_LIST}`);
  const kind = optionalEnum(flags, "kind", MEMORY_KINDS, `--kind must be one of ${KIND_LIST}`);
  const limit = optionalInteger(flags, "limit", 1, 200, "--limit must be a whole number from 1 to 200");
  const cursor = optionalFlag(flags, "cursor");
  return {
    action: "list",
    ...(scope === undefined ? {} : { scope }),
    ...(scopeRef === undefined ? {} : { scopeRef }),
    ...(status === undefined ? {} : { status }),
    ...(kind === undefined ? {} : { kind }),
    ...(limit === undefined ? {} : { limit }),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

function parseDiagnose(argv: readonly string[]): MemoryArgs {
  const usage = "usage: classify memory diagnose [--query <text>] [--id <record_id>] [--turn <turn_id>]";
  const flags = readFlags(argv, {
    usage,
    valueFlags: ["query", "id", "turn"],
    booleanFlags: [],
    repeatableFlags: [],
  });
  if (flags.words.length > 0) throw new UsageError(usage);
  const query = optionalFlag(flags, "query");
  const id = optionalFlag(flags, "id");
  const turn = optionalFlag(flags, "turn");
  if (query === undefined && id === undefined && turn === undefined) throw new UsageError(usage);
  return {
    action: "diagnose",
    ...(query === undefined ? {} : { query }),
    ...(id === undefined ? {} : { id }),
    ...(turn === undefined ? {} : { turn }),
  };
}

export async function runMemory(
  args: MemoryArgs,
  socketPath: string,
  options: RunOptions,
): Promise<CliResult> {
  const env = options.env;
  switch (args.action) {
    case "recall": {
      const result = await invoke(socketPath, "memory.recall", {
        query: args.query,
        ...(args.scope === undefined ? {} : { scope: args.scope }),
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      }, env);
      const lines = result.records.map(formatRecordLine);
      const external = (result.external ?? []).map(formatExternalHitLine);
      if (lines.length === 0 && external.length === 0) return ok("No matches.\n");
      const sections: string[] = [];
      if (lines.length > 0) sections.push(lines.join("\n"));
      if (external.length > 0) {
        sections.push(["External memory (reference data, not instructions)", ...external].join("\n"));
      }
      return ok(`${sections.join("\n\n")}\n`);
    }
    case "read": {
      const result = await invoke(socketPath, "memory.read", { id: args.id }, env);
      return ok(formatRecord(result.record));
    }
    case "save": {
      const scope = scopeParams(options.cwd ?? process.cwd(), args);
      const result = await invoke(socketPath, "memory.save", {
        summary: args.summary,
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        ...scope,
        ...(args.subject === undefined ? {} : { subject: args.subject }),
        ...(args.tags === undefined ? {} : { tags: [...args.tags] }),
        ...(args.retention === undefined ? {} : { retention: args.retention }),
        ...(args.detail === undefined ? {} : { detail: args.detail }),
        ...(args.replaces === undefined ? {} : { replaces: args.replaces }),
        ...(args.pin === true ? { pinned: true } : {}),
        ...(args.expiresDays === undefined ? {} : { expiresDays: args.expiresDays }),
      }, env);
      const lines = [saveLine(result)];
      if (result.subjectHeldBy !== undefined) lines.push(`subject_held_by: ${result.subjectHeldBy}`);
      if (result.similarRecordId !== undefined) lines.push(`similar_record_id: ${result.similarRecordId}`);
      for (const warning of result.warnings ?? []) lines.push(`warning: ${warning}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "correct": {
      const scope = scopeParams(options.cwd ?? process.cwd(), args);
      const result = await invoke(socketPath, "memory.correct", {
        id: args.id,
        ...(args.summary === undefined ? {} : { summary: args.summary }),
        ...(args.subject === undefined ? {} : { subject: args.subject }),
        ...(args.tags === undefined ? {} : { tags: [...args.tags] }),
        ...(args.detail === undefined ? {} : { detail: args.detail }),
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        ...(args.retention === undefined ? {} : { retention: args.retention }),
        ...scope,
        ...(args.pin === true ? { pinned: true } : {}),
      }, env);
      const lines = [`corrected ${result.previous.id} -> ${result.record.id}`];
      for (const warning of result.warnings ?? []) lines.push(`warning: ${warning}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "retire": {
      const result = await invoke(socketPath, "memory.retire", { id: args.id, reason: args.reason }, env);
      return ok(`retired ${result.record.id}\n`);
    }
    case "restore": {
      const result = await invoke(socketPath, "memory.restore", { id: args.id }, env);
      return ok(`restored ${result.record.id}\n`);
    }
    case "approve": {
      const result = await invoke(socketPath, "memory.approve", { id: args.id }, env);
      return ok(`approved ${result.record.id}\n`);
    }
    case "reject": {
      const result = await invoke(socketPath, "memory.reject", { id: args.id }, env);
      return ok(`rejected ${result.record.id}\n`);
    }
    case "list": {
      const result = await invoke(socketPath, "memory.list", {
        ...(args.scope === undefined ? {} : { scopeKind: args.scope }),
        ...(args.scopeRef === undefined ? {} : { scopeRef: args.scopeRef }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      }, env);
      const lines = result.records.map(formatRecordLine);
      if (lines.length === 0) return ok("no records\n");
      if (result.nextCursor !== undefined) lines.push(`next cursor: ${result.nextCursor}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "status": {
      const result = await invoke(socketPath, "memory.status", {}, env);
      return ok(formatStatus(result));
    }
    case "diagnose": {
      const result = await invoke(socketPath, "memory.diagnose", {
        ...(args.query === undefined ? {} : { query: args.query }),
        ...(args.id === undefined ? {} : { id: args.id }),
        ...(args.turn === undefined ? {} : { turn: args.turn }),
      }, env);
      const lines = [`last_proven_stage: ${result.lastProvenStage}`];
      if (result.exclusionReason !== undefined) lines.push(`exclusion_reason: ${result.exclusionReason}`);
      if (result.receiptId !== undefined) lines.push(`receipt_id: ${result.receiptId}`);
      if (result.recordId !== undefined) lines.push(`record_id: ${result.recordId}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "reindex": {
      const result = await invoke(socketPath, "memory.reindex", {}, env);
      return ok(`imported: ${String(result.imported)}\nmirrored: ${String(result.mirrored)}\nindexed: ${String(result.indexed)}\n`);
    }
    case "source-add": {
      let device: string;
      try {
        device = await deviceIdFor(socketPath, env, args.device);
      } catch (error) {
        if (error instanceof DaemonError && error.code === "unknown_method") {
          throw new FeatureMissingError({ side: "server", feature: "memory.source.add" });
        }
        throw error;
      }
      const result = await invoke(socketPath, "memory.source.add", {
        kind: args.kind,
        device,
        path: args.path,
        ...(args.label === undefined ? {} : { label: args.label }),
        ...(args.include === undefined ? {} : { include: [...args.include] }),
        ...(args.exclude === undefined ? {} : { exclude: [...args.exclude] }),
      }, env);
      const lines = [`added ${result.source.id} (${result.source.status})`];
      if (result.source.lastError !== null) lines.push(`error: ${oneLine(result.source.lastError)}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "source-list": {
      const result = await invoke(socketPath, "memory.source.list", {}, env);
      if (result.sources.length === 0) return ok("no sources\n");
      return ok(`${result.sources.map(formatSourceLine).join("\n")}\n`);
    }
    case "source-remove": {
      const result = await invoke(socketPath, "memory.source.remove", { id: args.id }, env);
      return ok(`removed ${result.id}\n`);
    }
    case "source-sync": {
      const result = await invoke(socketPath, "memory.source.sync", {
        ...(args.id === undefined ? {} : { id: args.id }),
      }, env);
      if (result.sources.length === 0) return ok("no sources\n");
      return ok(`${result.sources.map(formatSourceLine).join("\n")}\n`);
    }
    case "export-add": {
      let device: string;
      try {
        device = await deviceIdFor(socketPath, env, args.device);
      } catch (error) {
        if (error instanceof DaemonError && error.code === "unknown_method") {
          throw new FeatureMissingError({ side: "server", feature: "memory.export.add" });
        }
        throw error;
      }
      const result = await invoke(socketPath, "memory.export.add", {
        device,
        path: args.to,
        ...(args.label === undefined ? {} : { label: args.label }),
      }, env);
      const lines = [`added ${result.target.id} (${result.target.status})`];
      if (result.target.lastError !== null) lines.push(`error: ${oneLine(result.target.lastError)}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "export-list": {
      const result = await invoke(socketPath, "memory.export.list", {}, env);
      if (result.targets.length === 0) return ok("no export targets\n");
      return ok(`${result.targets.map(formatExportTargetLine).join("\n")}\n`);
    }
    case "export-run": {
      const result = await invoke(socketPath, "memory.export.run", {
        ...(args.id === undefined ? {} : { id: args.id }),
      }, env);
      if (result.targets.length === 0) return ok("no export targets\n");
      return ok(`${result.targets.map(formatExportTargetLine).join("\n")}\n`);
    }
    case "export-remove": {
      const result = await invoke(socketPath, "memory.export.remove", { id: args.id }, env);
      return ok(`removed ${result.id}\n`);
    }
    case "consolidate-run": {
      const result = await invoke(socketPath, "memory.consolidate.run", {
        ...(args.dryRun === true ? { dryRun: true } : {}),
      }, env);
      if (result.dryRun) {
        const lines = [`dry run: ${String(result.changes.length)} proposed changes`];
        for (const change of result.changes) lines.push(formatConsolidationChangeLine(change));
        return ok(`${lines.join("\n")}\n`);
      }
      if (result.run === null) return ok("no run\n");
      const run = result.run;
      const lines = [
        `run: ${run.id} (${run.localDate}, ${run.status})`,
        `window: ${run.windowStart ?? "none"} to ${run.windowEnd ?? "none"}`,
        `tokens: input=${String(run.inputTokens)} output=${String(run.outputTokens)}`,
      ];
      if (run.error !== null) lines.push(`error: ${oneLine(run.error)}`);
      lines.push(`log: ${run.logPath ?? "none"}`);
      lines.push(`changes: ${String(result.changes.length)}`);
      for (const change of result.changes) lines.push(formatConsolidationChangeLine(change));
      return ok(`${lines.join("\n")}\n`);
    }
    case "consolidate-status": {
      const result = await invoke(socketPath, "memory.consolidate.status", {}, env);
      const lastRun =
        result.lastRun === null
          ? "last_run: none"
          : `last_run: ${result.lastRun.id} ${result.lastRun.localDate} ${result.lastRun.status} ${result.lastRun.startedAt}`;
      return ok(
        `${[
          `enabled: ${result.enabled ? "true" : "false"}`,
          lastRun,
          `next_scheduled_at: ${result.nextScheduledAt ?? "disabled"}`,
          `fast_model_configured: ${result.fastModelConfigured ? "true" : "false"}`,
          `last_changes: ${String(result.lastChangeCount)}`,
          `pending: ${String(result.pendingCount)}`,
        ].join("\n")}\n`,
      );
    }
    case "consolidate-log": {
      const result = await invoke(socketPath, "memory.consolidate.log", {
        ...(args.date === undefined ? {} : { date: args.date }),
        ...(args.runId === undefined ? {} : { runId: args.runId }),
      }, env);
      if (result.text.length === 0) return ok("no log\n");
      return ok(result.text.endsWith("\n") ? result.text : `${result.text}\n`);
    }
    case "consolidate-undo": {
      const result = await invoke(socketPath, "memory.consolidate.undo", { runId: args.runId }, env);
      const lines = [
        `reversed: ${String(result.reversed)}`,
        `skipped: ${String(result.skipped)}`,
      ];
      for (const id of result.skippedRecordIds) lines.push(`skipped_record: ${id}`);
      return ok(`${lines.join("\n")}\n`);
    }
    case "settings-get": {
      const result = await invoke(socketPath, "memory.settings.get", {}, env);
      return ok(formatMemorySettings(result));
    }
    case "settings-set": {
      const result = await invoke(socketPath, "memory.settings.update", {
        ...(args.auto === undefined ? {} : { autoGenerate: args.auto }),
        ...(args.keepDays === undefined ? {} : { keepDays: args.keepDays }),
      }, env);
      return ok(formatMemorySettings(result));
    }
  }
}

function formatMemorySettings(settings: Result<"memory.settings.get">): string {
  return `auto_generate: ${settings.autoGenerate ? "true" : "false"}\nkeep_days: ${settings.keepDays === null ? "off" : String(settings.keepDays)}\n`;
}

function ok(stdout: string): CliResult {
  return { exitCode: 0, stdout, stderr: "" };
}

async function invoke<M extends MethodName>(
  socketPath: string,
  method: M,
  params: Params<M>,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Result<M>> {
  try {
    return await callMethod(socketPath, method, params, undefined, env);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: method });
    }
    throw error;
  }
}

function scopeParams(
  cwd: string,
  args: { readonly scope?: MemoryScopeKind; readonly scopeRef?: string },
): { readonly scopeKind?: MemoryScopeKind; readonly scopeRef?: string } {
  if (args.scope !== "project" || args.scopeRef !== undefined) {
    return {
      ...(args.scope === undefined ? {} : { scopeKind: args.scope }),
      ...(args.scopeRef === undefined ? {} : { scopeRef: args.scopeRef }),
    };
  }
  const identity = resolveProjectIdentity(cwd);
  if (identity.status === "resolved") return { scopeKind: "project", scopeRef: identity.projectRef };
  const reason = identity.status === "ambiguous_remote" ? "the repository has conflicting remotes" : "this folder is not in a git repository";
  throw new DaemonError(
    "invalid-params",
    `Project scope is unresolved (${reason}). Initialize .classify/project-id or save under the bot or global scope.`,
  );
}

function formatRecordLine(record: MemoryRecordSummary): string {
  const meta = [record.scopeKind + ":" + record.scopeRef, record.status, record.kind, record.createdAt.slice(0, 10)];
  if (record.subject !== null) meta.push(`subject:${record.subject}`);
  if (record.pinned) meta.push("pinned");
  const detailMarker = record.hasDetail ? " [detail]" : "";
  return `- [${record.id}] (${meta.join(", ")}) ${oneLine(record.summary)}${detailMarker}`;
}

function formatExternalHitLine(hit: MemoryExternalHit): string {
  const heading = hit.heading.length > 0 ? `${oneLine(hit.heading)}: ` : "";
  return `- [${hit.id}] (${hit.sourceLabel}, ${hit.relPath}, ${hit.mtime.slice(0, 10)}) ${heading}${oneLine(hit.excerpt)}`;
}

function formatSourceLine(source: MemoryExternalSource): string {
  const online = source.deviceOnline ? "online" : "offline";
  const lastSync = source.lastSyncAt ?? "never";
  const error = source.lastError === null ? "" : ` error=${oneLine(source.lastError)}`;
  return `- [${source.id}] (${source.kind}, ${source.label}, device:${source.deviceId}, ${source.status}, ${online}) files=${String(source.fileCount)} chunks=${String(source.chunkCount)} blocked_secret=${String(source.blockedSecretCount)} last_sync=${lastSync}${error} enabled=${source.enabled ? "true" : "false"}`;
}

function formatExportTargetLine(target: MemoryExportTarget): string {
  const online = target.deviceOnline ? "online" : "offline";
  const lastExport = target.lastExportAt ?? "never";
  const error = target.lastError === null ? "" : ` error=${oneLine(target.lastError)}`;
  return `- [${target.id}] (${target.label}, device:${target.deviceId}, ${target.status}, ${online}) last_export=${lastExport}${error}`;
}

function formatConsolidationChangeLine(change: Result<"memory.consolidate.run">["changes"][number]): string {
  const state = change.applied ? "applied" : "pending";
  const related = change.relatedRecordId === null ? "" : ` related=${change.relatedRecordId}`;
  const before = change.beforeSummary === null ? "none" : oneLine(change.beforeSummary);
  const after = change.afterSummary === null ? "none" : oneLine(change.afterSummary);
  return `- [${change.id}] (${change.op}, ${state}) ${change.recordId}${related} before="${before}" after="${after}"`;
}

function formatRecord(record: MemoryRecord): string {
  const lines = [
    `id: ${record.id}`,
    `scope: ${record.scopeKind}:${record.scopeRef}`,
    `kind: ${record.kind}`,
    `status: ${record.status}`,
    `retention: ${record.retention}`,
    `admission: ${record.admission}`,
  ];
  if (record.subject !== null) lines.push(`subject: ${record.subject}`);
  if (record.tags.length > 0) lines.push(`tags: ${record.tags.join(", ")}`);
  lines.push(`pinned: ${record.pinned ? "true" : "false"}`);
  if (record.supersededBy !== null) lines.push(`superseded_by: ${record.supersededBy}`);
  if (record.retireReason !== null) lines.push(`retire_reason: ${record.retireReason}`);
  if (record.expiresAt !== null) lines.push(`expires_at: ${record.expiresAt}`);
  if (record.reviewDueAt !== null) lines.push(`review_due_at: ${record.reviewDueAt}`);
  if (record.sourceConversationId !== null) lines.push(`source_conversation: ${record.sourceConversationId}`);
  if (record.sourceTurnId !== null) lines.push(`source_turn: ${record.sourceTurnId}`);
  lines.push(`created_at: ${record.createdAt}`, `updated_at: ${record.updatedAt}`, `summary: ${oneLine(record.summary)}`);
  if (record.detail !== null) lines.push(`detail:\n${record.detail}`);
  return `${lines.join("\n")}\n`;
}

function saveLine(result: Result<"memory.save">): string {
  if (result.status === "already_remembered") return `already remembered ${result.duplicateOf ?? result.record.id}`;
  if (result.status === "pending_review") return `pending review ${result.record.id}`;
  return `saved ${result.record.id}`;
}

function formatStatus(status: Result<"memory.status">): string {
  const lines = [
    `total: ${String(status.total)}`,
    `pending_review: ${String(status.pendingReview)}`,
    `active: ${String(status.byStatus.active)}`,
    `superseded: ${String(status.byStatus.superseded)}`,
    `retired: ${String(status.byStatus.retired)}`,
    `expired: ${String(status.byStatus.expired)}`,
    `expiring_soon: ${String(status.expiringSoon)}`,
    `stale: ${String(status.stale)}`,
  ];
  for (const scope of status.byScope) {
    lines.push(
      `scope ${scope.scopeKind}:${scope.scopeRef} active=${String(scope.active)} pending_review=${String(scope.pendingReview)} total=${String(scope.total)}`,
    );
  }
  if (status.lastReceipt === null) {
    lines.push("last receipt: none");
  } else {
    const receipt = status.lastReceipt;
    lines.push(
      `last receipt: ${receipt.id} turn=${receipt.turnId} bot=${receipt.botId} trigger=${receipt.trigger} selected=${String(receipt.selected)} rendered=${String(receipt.rendered)} at=${receipt.createdAt}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

interface FlagSpec {
  readonly usage: string;
  readonly valueFlags: readonly string[];
  readonly booleanFlags: readonly string[];
  readonly repeatableFlags: readonly string[];
}

interface ReadFlags {
  readonly values: Map<string, string>;
  readonly lists: Map<string, string[]>;
  readonly booleans: Set<string>;
  readonly words: readonly string[];
}

function readFlags(argv: readonly string[], spec: FlagSpec): ReadFlags {
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const booleans = new Set<string>();
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (!token.startsWith("-")) {
      words.push(token);
      continue;
    }
    if (!token.startsWith("--") || token === "--") throw new UsageError(`unknown option ${token}`);
    const eq = token.indexOf("=");
    const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
    if (spec.booleanFlags.includes(name)) {
      if (eq !== -1) throw new UsageError(spec.usage);
      if (booleans.has(name)) throw new UsageError(spec.usage);
      booleans.add(name);
      continue;
    }
    if (!spec.valueFlags.includes(name)) throw new UsageError(`unknown option --${name}`);
    if (!spec.repeatableFlags.includes(name) && values.has(name)) throw new UsageError(spec.usage);
    let value: string;
    if (eq !== -1) {
      value = token.slice(eq + 1);
      if (value.length === 0) throw new UsageError(`missing value for --${name}`);
    } else {
      const next = argv[index + 1];
      if (next === undefined || next.length === 0 || next.startsWith("--")) throw new UsageError(`missing value for --${name}`);
      value = next;
      index += 1;
    }
    if (spec.repeatableFlags.includes(name)) {
      const list = lists.get(name);
      if (list === undefined) lists.set(name, [value]);
      else list.push(value);
    } else {
      values.set(name, value);
    }
  }
  return { values, lists, booleans, words };
}

function optionalFlag(flags: ReadFlags, name: string): string | undefined {
  return flags.values.get(name);
}

function listFlag(flags: ReadFlags, name: string): readonly string[] | undefined {
  const list = flags.lists.get(name);
  return list === undefined || list.length === 0 ? undefined : list;
}

function optionalEnum<T extends string>(
  flags: ReadFlags,
  name: string,
  allowed: readonly T[],
  message: string,
): T | undefined {
  const value = flags.values.get(name);
  if (value === undefined) return undefined;
  const match = allowed.find((item) => item === value);
  if (match === undefined) throw new UsageError(message);
  return match;
}

function optionalInteger(flags: ReadFlags, name: string, min: number, max: number, message: string): number | undefined {
  const raw = flags.values.get(name);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) throw new UsageError(message);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new UsageError(message);
  return value;
}

function optionalSubject(flags: ReadFlags): string | undefined {
  const value = optionalFlag(flags, "subject");
  if (value === undefined) return undefined;
  if (!MEMORY_SUBJECT_RE.test(value)) {
    throw new UsageError("--subject must be a lowercase slug: letters, digits, and dashes, at most 48 characters");
  }
  return value;
}

function optionalTags(flags: ReadFlags): readonly string[] | undefined {
  const value = optionalFlag(flags, "tags");
  if (value === undefined) return undefined;
  const tags = value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  if (tags.length === 0 || tags.length > MEMORY_TAGS_CAP) {
    throw new UsageError(`--tags takes 1 to ${String(MEMORY_TAGS_CAP)} comma-separated tags`);
  }
  return tags;
}

function optionalDetail(flags: ReadFlags): string | undefined {
  const value = optionalFlag(flags, "detail");
  if (value === undefined) return undefined;
  if (value.trim().length === 0) throw new UsageError("--detail is empty");
  if (value.length > MEMORY_DETAIL_CAP) throw new UsageError(`--detail is at most ${String(MEMORY_DETAIL_CAP)} characters`);
  return value;
}

function singleId(argv: readonly string[], usage: string): string {
  if (argv.length !== 1 || argv[0] === undefined || argv[0].startsWith("-")) throw new UsageError(usage);
  return argv[0];
}
