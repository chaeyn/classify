import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  parse,
  teamRoutingEvent,
  type Params,
  type TeamRouteLogContext,
  type TeamRouteLogCorrection,
  type TeamRouteLogRow,
  type TeamRoutingEvent,
  type TeamRoutingOp,
  type TeamRouteRouting,
  type TeamRouteRoutingCorrection,
  type TeamRouteRoutingRule,
  type TeamRoutingRule,
  type TeamRoutingRuleRef,
} from "@chaeyn/classify-protocol";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { requestApproval } from "../approvals/store.js";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { copiesUntrusted, untrustedText } from "../bots/soul.js";
import { insertMessage } from "../conversations/messages.js";
import { readTeamRouteLogPost } from "../conversations/team-route-log.js";
import { teamRoster, type TeamRosterMember } from "../conversations/teams.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { json, text, textOrNull, type Row } from "../db/rows.js";
import { estimateTokens } from "../loop/tokens.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { containsSecret } from "../tools/redact.js";
import { activeItems, appendLine, retireItem, type MemoryItem } from "./items.js";
import {
  aboutOf,
  contentWords,
  patternKeywords,
  patternOf,
  routingTerms,
  ruleMatches,
  ruleSimilarity,
  similarity,
  stripped,
} from "./routing-match.js";
import {
  actorOf,
  botAccess,
  rememberedResult,
  rememberResult,
  resolveTeam,
  serial,
  type TeamInfo,
} from "./team.js";

export const ROUTING_RULE_CAP = 20;
export const ROUTING_TOKEN_CAP = 600;
const ABOUT_CAP = 80;
const SAME_RULE_SIMILARITY = 0.6;
const RULE_PATTERN = /^Posts like "([^"]+)" are answered by (.+?)(?: \[bot:([A-Za-z0-9][A-Za-z0-9._:-]*)( learned)?\])?$/;
const MARKER_LINE =
  /^(\s*(?:[-*+]|\d+[.)])\s+Posts like "[^"]+" are answered by )(.+?)(\s*\[bot:([A-Za-z0-9][A-Za-z0-9._:-]*)(?: learned)?\](?:\s*\(as of \d{4}-\d{2}-\d{2}\))?\s*)$/;
const KEY_PREFIX = "routing:";
const pendingByPath = new Map<string, Set<Promise<void>>>();
const pendingByDb = new WeakMap<DatabaseSync, Set<Promise<void>>>();

type RoutingViewHost = Pick<Services, "db" | "hub" | "now" | "dataDir" | "log">;
type RoutingLearningHost = Pick<Services, "db" | "hub" | "now" | "log"> & { readonly dataDir?: string };
type RoutingReadHost = { readonly db: DatabaseSync; readonly dataDir?: string; readonly now: () => Date };
const ROUTING_RECENT_DAYS = 30;
const ROUTING_RECENT_CORRECTIONS = 5;

interface TeamRoutingView {
  readonly rules: TeamRoutingRule[];
  readonly tokens: number;
  readonly cap: number;
  readonly max: number;
}

interface TeamRoutingChangeResult extends TeamRoutingView {
  readonly message: string;
}

interface TeamFiles {
  readonly source: string;
  readonly superseded: string;
}

interface TeamLookup {
  readonly roster: readonly TeamRosterMember[];
  readonly live: ReadonlySet<string>;
  readonly names: ReadonlyMap<string, string>;
}

interface RoutingEntry {
  readonly item: MemoryItem;
  readonly raw: string;
  readonly text: string;
  readonly parsed: boolean;
  readonly about: string | null;
  readonly bot: string | null;
  readonly learned: boolean;
  readonly active: boolean;
  readonly date: string | null;
}

type ChangeRequest =
  | { readonly op: "add"; readonly about: string; readonly bot: string }
  | { readonly op: "edit"; readonly old: string; readonly about?: string; readonly bot?: string }
  | { readonly op: "remove"; readonly old: string }
  | { readonly op: "clear" }
  | { readonly op: "undo"; readonly message: string };

interface UndoRow {
  readonly messageId: string;
  readonly data: Record<string, unknown>;
  readonly event: TeamRoutingEvent;
}

interface PlannedChange {
  readonly op: TeamRoutingOp;
  readonly source: string;
  readonly superseded: string;
  readonly before: readonly TeamRoutingRuleRef[];
  readonly after: readonly TeamRoutingRuleRef[];
  readonly body: string | null;
  readonly drop: readonly string[] | "all";
  readonly description: string;
  readonly exact: ChangeRequest;
  readonly undoRow: UndoRow | null;
}

export function readTeamRouting(
  host: RoutingViewHost,
  caller: Caller,
  params: Params<"team.routing.read">,
): TeamRoutingView {
  const team = resolveTeam(host.db, caller, params.team);
  return viewOf(host.db, team.id, readState(host, team.id).source);
}

export function readRoutingForRouter(
  host: RoutingReadHost,
  teamId: string,
): TeamRouteRouting | undefined {
  let lookup: TeamLookup | null;
  try {
    lookup = lookupFor(host.db, teamId);
  } catch {
    lookup = null;
  }
  let entries: RoutingEntry[] = [];
  let rules: TeamRouteRoutingRule[] = [];
  if (host.dataDir !== undefined && lookup !== null) {
    try {
      const source = readMemoryText(teamMemoryFolder(host.dataDir, teamId), "routing.md");
      entries = entriesOf(source, lookup);
      const active = entries
        .filter((entry) => entry.active && entry.parsed && entry.about !== null && entry.bot !== null)
        .sort((left, right) => {
          const a = left.date ?? "";
          const b = right.date ?? "";
          if (a !== b) return a < b ? 1 : -1;
          return right.item.index - left.item.index;
        });
      const chosen: RoutingEntry[] = [];
      for (const entry of active) {
        if (chosen.length >= ROUTING_RULE_CAP) break;
        const next = [...chosen, entry];
        if (tokensOf(next) > ROUTING_TOKEN_CAP) continue;
        chosen.push(entry);
      }
      rules = chosen.map((entry) => ({ about: entry.about as string, bot: entry.bot as string }));
    } catch {
      entries = [];
      rules = [];
    }
  }
  let corrections: TeamRouteRoutingCorrection[] = [];
  if (lookup !== null) {
    try {
      const since = new Date(host.now().getTime() - ROUTING_RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const rows = host.db
        .prepare(
          `SELECT post_id, context, corrections, roles FROM team_route_log
           WHERE conversation_id = ? AND corrections <> '[]' AND updated_at >= ?
           ORDER BY updated_at DESC LIMIT 50`,
        )
        .all(teamId, since);
      for (const row of rows) {
        if (corrections.length >= ROUTING_RECENT_CORRECTIONS) break;
        const history = json(row, "corrections") as TeamRouteLogCorrection[];
        const last = history.at(-1);
        if (last === undefined || last.dropped === true) continue;
        const roles = json(row, "roles") as TeamRouteLogRow["roles"];
        if (roles.some((item) => item.role === "answer" && item.bot === last.bot)) continue;
        const context = json(row, "context") as TeamRouteLogContext;
        if (context.named.length !== 0 || context.quotedAuthor !== null) continue;
        if (!lookup.live.has(last.bot)) continue;
        const message = host.db
          .prepare("SELECT text, data FROM messages WHERE id = ? AND kind = 'user'")
          .get(text(row, "post_id"));
        if (message === undefined) continue;
        if (typeof dataRecord(message)["replyTo"] === "string") continue;
        const postText = text(message, "text");
        const about = aboutOf(postText, context.members);
        if (contentWords(about).length < 2) continue;
        if (containsSecret(postText)) continue;
        const same = findSameRule(entries, about);
        if (same !== null && same.bot !== last.bot) continue;
        const from = Array.isArray(last.from) ? last.from.slice(0, 6) : [];
        corrections.push({ post: about, bot: last.bot, ...(from.length > 0 ? { from } : {}) });
      }
    } catch {
      corrections = [];
    }
  }
  if (rules.length === 0 && corrections.length === 0) return undefined;
  return { rules, corrections };
}

export async function changeTeamRouting(
  host: RoutingViewHost,
  caller: Caller,
  params: Params<"team.routing.change">,
): Promise<TeamRoutingChangeResult> {
  const team = resolveTeam(host.db, caller, params.team);
  const request = requestOf(params);
  if (caller.kind === "bot") {
    const access = botAccess(host, caller);
    if (access === "approve") return approveAndApply(host, caller, team, request, params.key);
  }
  return serial(team.id, () => {
    const stored = rememberedResult(host.db, keyOf(params.key)) as TeamRoutingChangeResult | undefined;
    if (stored !== undefined) return stored;
    guardNewText(host, caller, request);
    const result = applyPlanned(host, caller, team, request, false);
    rememberResult(host.db, keyOf(params.key), result);
    return result;
  });
}

async function approveAndApply(
  host: RoutingViewHost,
  caller: Extract<Caller, { kind: "bot" }>,
  team: TeamInfo,
  request: ChangeRequest,
  key: string,
): Promise<TeamRoutingChangeResult> {
  const stored = rememberedResult(host.db, keyOf(key)) as TeamRoutingChangeResult | undefined;
  if (stored !== undefined) return stored;
  guardNewText(host, caller, request);
  const actorName = actorOf(host.db, caller).name;
  const preview = planChange(host, team.id, readState(host, team.id), request, today(host), false, actorName);
  const detail = JSON.stringify({
    team: team.id,
    op: preview.exact.op,
    before: preview.before,
    after: preview.after,
    change: preview.exact,
  });
  const answer = await requestApproval({
    db: host.db,
    hub: host.hub,
    now: host.now().toISOString(),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    tool: "team.routing.change",
    summary: `Team ${team.title}: ${preview.description}`,
    detail,
    actor: `bot:${caller.botId}`,
  });
  if (answer !== "allow") {
    if (answer === "expire") throw new MethodError("forbidden", APPROVAL_EXPIRED);
    throw new MethodError("forbidden", "the approval was denied");
  }
  return serial(team.id, () => {
    const existing = rememberedResult(host.db, keyOf(key)) as TeamRoutingChangeResult | undefined;
    if (existing !== undefined) return existing;
    const result = applyPlanned(host, caller, team, preview.exact, true);
    rememberResult(host.db, keyOf(key), result);
    return result;
  });
}

function applyPlanned(
  host: RoutingViewHost,
  caller: Caller,
  team: TeamInfo,
  request: ChangeRequest,
  exactMatch: boolean,
): TeamRoutingChangeResult {
  const current = readState(host, team.id);
  const actor = actorOf(host.db, caller);
  const plan = planChange(host, team.id, current, request, today(host), exactMatch, actor.name);
  if (!writeFiles(host, team.id, current, { source: plan.source, superseded: plan.superseded })) {
    throw new MethodError("unavailable", "team routing could not be saved");
  }
  if (plan.drop === "all") dropCorrections(host.db, team.id, "all");
  else if (plan.drop.length > 0) dropCorrections(host.db, team.id, plan.drop);
  const view = viewOf(host.db, team.id, plan.source);
  if (plan.undoRow !== null) {
    markUndone(host, team.id, plan.undoRow);
    return { ...view, message: plan.undoRow.messageId };
  }
  const rowId = randomUUID();
  if (plan.body !== null) {
    try {
      insertRoutingRow(host, team.id, rowId, actor.botId, plan.body, {
        team: team.id,
        op: plan.op,
        before: plan.before,
        after: plan.after,
        undone: false,
      });
    } catch (error) {
      host.log?.("error", "team routing row", {
        team: team.id,
        error: error instanceof Error ? error.name : "Error",
      });
    }
  }
  return { ...view, message: rowId };
}

function planChange(
  host: RoutingViewHost,
  teamId: string,
  state: TeamFiles,
  request: ChangeRequest,
  date: string,
  exactMatch: boolean,
  actorName: string,
): PlannedChange {
  const lookup = lookupFor(host.db, teamId);
  switch (request.op) {
    case "add":
      return planAdd(state, request.about, request.bot, date, lookup, actorName);
    case "edit":
      return planEdit(state, request, date, exactMatch, lookup, actorName);
    case "remove":
      return planRemove(state, request.old, date, exactMatch, lookup, actorName);
    case "clear":
      return planClear(host, teamId, state, date, actorName);
    case "undo":
      return planUndo(host, teamId, state, request.message, date, exactMatch, lookup);
  }
}

function planAdd(
  state: TeamFiles,
  inputAbout: string,
  inputBot: string,
  date: string,
  lookup: TeamLookup,
  actorName: string,
): PlannedChange {
  const about = cleanAbout(inputAbout, lookup.roster);
  const bot = resolveBot(lookup, inputBot);
  const entries = entriesOf(state.source, lookup);
  const same = findSameRule(entries, about);
  let source = state.source;
  let superseded = state.superseded;
  const before: TeamRoutingRuleRef[] = [];
  if (same !== null) {
    if (!same.learned) throw duplicateRule();
    const retired = retireItem(source, same.item.index, date, "replaced");
    if (retired === null) throw new MethodError("conflict", "This rule changed since.");
    source = retired.facts;
    superseded = appendLine(superseded, retired.line);
    before.push(refOf(same));
  }
  const rule = { about, bot, learned: false };
  const line = lineFor(rule, nameOf(lookup, bot), date);
  source = appendLine(source, line);
  assertFits(state.source, source, lookup);
  const after = [rule];
  return {
    op: "add",
    source,
    superseded,
    before,
    after,
    body: `${actorName} added a routing rule: ${displayRule(rule, lookup)}`,
    drop: same !== null && same.about !== null ? [same.about] : [],
    description: `Add routing rule: ${displayRule(rule, lookup)}`,
    exact: { op: "add", about, bot },
    undoRow: null,
  };
}

function planEdit(
  state: TeamFiles,
  request: Extract<ChangeRequest, { readonly op: "edit" }>,
  date: string,
  exactMatch: boolean,
  lookup: TeamLookup,
  actorName: string,
): PlannedChange {
  if (request.about === undefined && request.bot === undefined) {
    throw new MethodError("invalid_params", "Give a new about or bot for the rule.");
  }
  const entries = entriesOf(state.source, lookup);
  const entry = findRule(entries, request.old, exactMatch);
  if (!entry.parsed || entry.about === null || entry.bot === null) {
    throw new MethodError("invalid_params", "That line is not a routing rule.");
  }
  const about = request.about === undefined ? entry.about : cleanAbout(request.about, lookup.roster);
  const bot = request.bot === undefined ? entry.bot : resolveBot(lookup, request.bot);
  const clash = entries.find(
    (other) =>
      other.active &&
      other.parsed &&
      other.about !== null &&
      other.item.index !== entry.item.index &&
      ruleSimilarity(about, other.about) >= SAME_RULE_SIMILARITY,
  );
  if (clash !== undefined) throw duplicateRule();
  const rule = { about, bot, learned: false };
  const retired = retireItem(state.source, entry.item.index, date, "changed");
  if (retired === null) throw new MethodError("conflict", "This rule changed since.");
  const source = appendLine(retired.facts, lineFor(rule, nameOf(lookup, bot), date));
  const superseded = appendLine(state.superseded, retired.line);
  assertFits(state.source, source, lookup);
  const before = [refOf(entry)];
  return {
    op: "edit",
    source,
    superseded,
    before,
    after: [rule],
    body: `${actorName} changed a routing rule: ${entry.text} -> ${displayRule(rule, lookup)}`,
    drop: [entry.about],
    description: `Change routing rule: ${entry.text} -> ${displayRule(rule, lookup)}`,
    exact: {
      op: "edit",
      old: entry.text,
      ...(request.about === undefined ? {} : { about }),
      ...(request.bot === undefined ? {} : { bot }),
    },
    undoRow: null,
  };
}

function planRemove(
  state: TeamFiles,
  query: string,
  date: string,
  exactMatch: boolean,
  lookup: TeamLookup,
  actorName: string,
): PlannedChange {
  const entries = entriesOf(state.source, lookup);
  const entry = findRule(entries, query, exactMatch);
  if (!entry.parsed || entry.about === null || entry.bot === null) {
    throw new MethodError("invalid_params", "That line is not a routing rule.");
  }
  const retired = retireItem(state.source, entry.item.index, date, "removed");
  if (retired === null) throw new MethodError("conflict", "This rule changed since.");
  const before = [refOf(entry)];
  return {
    op: "remove",
    source: retired.facts,
    superseded: appendLine(state.superseded, retired.line),
    before,
    after: [],
    body: `${actorName} removed a routing rule: ${entry.text}`,
    drop: [entry.about],
    description: `Remove routing rule: ${entry.text}`,
    exact: { op: "remove", old: entry.text },
    undoRow: null,
  };
}

function planClear(
  host: RoutingViewHost,
  teamId: string,
  state: TeamFiles,
  date: string,
  actorName: string,
): PlannedChange {
  const lookup = lookupFor(host.db, teamId);
  const entries = entriesOf(state.source, lookup);
  if (entries.length === 0) throw new MethodError("conflict", "There are no routing rules.");
  const before = entries.filter((entry) => entry.parsed && entry.about !== null && entry.bot !== null).map(refOf);
  let source = state.source;
  let superseded = state.superseded;
  for (let left = entries.length; left > 0; left -= 1) {
    const first = activeItems(source)[0];
    if (first === undefined) break;
    const moved = retireItem(source, first.index, date, "cleared");
    if (moved === null) break;
    source = moved.facts;
    superseded = appendLine(superseded, moved.line);
  }
  if (activeItems(source).length > 0) source = "";
  return {
    op: "clear",
    source,
    superseded,
    before,
    after: [],
    body: `${actorName} cleared all routing rules`,
    drop: "all",
    description: `Clear all routing rules (${String(entries.length)})`,
    exact: { op: "clear" },
    undoRow: null,
  };
}

function planUndo(
  host: RoutingViewHost,
  teamId: string,
  state: TeamFiles,
  messageId: string,
  date: string,
  exactMatch: boolean,
  lookup: TeamLookup,
): PlannedChange {
  const undo = readUndoRow(host.db, teamId, messageId, exactMatch);
  const event = undo.event;
  if (event.undone) throw new MethodError("conflict", "This change was already undone.");
  const entries = entriesOf(state.source, lookup);
  const removed: RoutingEntry[] = [];
  for (const ref of event.after) {
    const matches = entries.filter(
      (entry) =>
        entry.parsed &&
        entry.about === ref.about &&
        entry.bot === ref.bot &&
        entry.learned === ref.learned &&
        !removed.includes(entry),
    );
    if (matches.length !== 1) throw new MethodError("conflict", "This rule changed since.");
    removed.push(matches[0] as RoutingEntry);
  }
  const remaining = entries.filter((entry) => !removed.includes(entry));
  const virtual: { readonly about: string; readonly bot: string; readonly active: boolean }[] = remaining
    .filter((entry) => entry.active && entry.parsed && entry.about !== null && entry.bot !== null)
    .map((entry) => ({ about: entry.about as string, bot: entry.bot as string, active: true }));
  const additions: { readonly rule: TeamRoutingRuleRef; readonly line: string }[] = [];
  for (const ref of event.before) {
    const same = virtual.find((other) => ruleSimilarity(ref.about, other.about) >= SAME_RULE_SIMILARITY);
    if (same !== undefined) {
      if (same.bot !== ref.bot) throw new MethodError("conflict", "This rule changed since.");
      continue;
    }
    const line = lineFor(ref, nameOf(lookup, ref.bot), date);
    additions.push({ rule: ref, line });
    virtual.push({ about: ref.about, bot: ref.bot, active: lookup.live.has(ref.bot) });
  }
  let source = state.source;
  let superseded = state.superseded;
  for (const entry of removed) {
    const moved = retireItem(source, entry.item.index, date, "undo");
    if (moved === null) throw new MethodError("conflict", "This rule changed since.");
    source = moved.facts;
    superseded = appendLine(superseded, moved.line);
  }
  for (const addition of additions) source = appendLine(source, addition.line);
  return {
    op: event.op,
    source,
    superseded,
    before: event.before,
    after: event.after,
    body: null,
    drop: event.after.map((ref) => ref.about),
    description: `Undo a routing rule change: ${messageId}`,
    exact: { op: "undo", message: messageId },
    undoRow: undo,
  };
}

function readUndoRow(db: DatabaseSync, teamId: string, messageId: string, exactMatch: boolean): UndoRow {
  const row = db.prepare("SELECT conversation_id, data FROM messages WHERE id = ? AND kind = 'event'").get(messageId);
  if (row === undefined || text(row, "conversation_id") !== teamId) throw noChange(messageId, exactMatch);
  const data = dataRecord(row);
  const parsed = parse(teamRoutingEvent, data["teamRouting"]);
  if (!parsed.ok || parsed.value.team !== teamId) throw noChange(messageId, exactMatch);
  return { messageId, data, event: parsed.value };
}

function noChange(messageId: string, exactMatch: boolean): MethodError {
  if (exactMatch) return new MethodError("conflict", "This rule changed since.");
  return new MethodError("not_found", `no routing rule change ${messageId}`);
}

function findRule(entries: readonly RoutingEntry[], query: string, exactMatch: boolean): RoutingEntry {
  const needle = normalizeText(query).toLowerCase();
  const whole = entries.filter(
    (entry) =>
      normalizeText(entry.text).toLowerCase() === needle ||
      (entry.parsed && entry.about !== null && normalizeText(entry.about).toLowerCase() === needle),
  );
  if (exactMatch) {
    if (whole.length === 1) return whole[0] as RoutingEntry;
    throw new MethodError("conflict", "This rule changed since.");
  }
  if (needle.length === 0) throw new MethodError("invalid_params", "Name part of the rule with --old.");
  if (whole.length === 1) return whole[0] as RoutingEntry;
  const matches = entries.filter((entry) => normalizeText(entry.text).toLowerCase().includes(needle));
  if (matches.length === 1) return matches[0] as RoutingEntry;
  const listing = entries.length === 0 ? "(no rules)" : entries.map((entry) => `- ${entry.text}`).join("\n");
  if (matches.length === 0) {
    throw new MethodError("invalid_params", `No routing rule matches "${normalizeText(query)}".\nRules:\n${listing}`);
  }
  throw new MethodError(
    "invalid_params",
    `More than one routing rule matches "${normalizeText(query)}". Use a longer part.\nRules:\n${listing}`,
  );
}

function guardNewText(host: RoutingViewHost, caller: Caller, request: ChangeRequest): void {
  if (caller.kind !== "bot") return;
  const about = request.op === "add" ? request.about : request.op === "edit" ? request.about : undefined;
  if (about === undefined) return;
  if (containsSecret(about)) throw new MethodError("forbidden", "A routing rule cannot contain a secret.");
  if (copiesUntrusted(about, untrustedText(host.db, caller.botId, caller.turnId))) {
    throw new MethodError(
      "forbidden",
      "A routing rule cannot quote tool output or another bot's message. Write the rule in your own words.",
    );
  }
}

function requestOf(params: Params<"team.routing.change">): ChangeRequest {
  switch (params.op) {
    case "add":
      return { op: "add", about: params.about, bot: params.bot };
    case "edit":
      return {
        op: "edit",
        old: params.old,
        ...(params.about === undefined ? {} : { about: params.about }),
        ...(params.bot === undefined ? {} : { bot: params.bot }),
      };
    case "remove":
      return { op: "remove", old: params.old };
    case "clear":
      return { op: "clear" };
    case "undo":
      return { op: "undo", message: params.message };
  }
}

function lookupFor(db: DatabaseSync, teamId: string): TeamLookup {
  const roster = teamRoster(db, teamId);
  const names = new Map<string, string>();
  const rows = db.prepare("SELECT id, name FROM bots").all();
  for (const row of rows) {
    const id = text(row, "id");
    const name = textOrNull(row, "name")?.trim() ?? "";
    names.set(id, name.length > 0 ? name : id);
  }
  for (const member of roster) {
    if (!names.has(member.id)) names.set(member.id, member.name);
  }
  return { roster, live: new Set(roster.map((member) => member.id)), names };
}

function nameOf(lookup: TeamLookup, botId: string, fallback?: string): string {
  return lookup.names.get(botId) ?? fallback ?? botId;
}

function resolveBot(lookup: TeamLookup, name: string): string {
  const lower = name.trim().toLowerCase();
  const found = lookup.roster.find(
    (member) => member.id.toLowerCase() === lower || member.name.toLowerCase() === lower,
  );
  if (found === undefined) throw new MethodError("invalid_params", `${name} is not a member of this team`);
  return found.id;
}

function cleanAbout(input: string, roster: readonly TeamRosterMember[]): string {
  const clean = stripped(input, roster).replace(/"/g, "'");
  const keywords = patternKeywords(clean);
  const about = keywords === null ? clean : keywords.join(", ");
  if (about.length > ABOUT_CAP) {
    throw new MethodError("invalid_params", `A routing rule is about at most ${String(ABOUT_CAP)} characters.`);
  }
  if (contentWords(about).length === 0) throw new MethodError("invalid_params", "A routing rule needs words.");
  return about;
}

function entriesOf(source: string, lookup: TeamLookup): RoutingEntry[] {
  return activeItems(source).map((item) => {
    const match = RULE_PATTERN.exec(item.text);
    if (match === null) {
      return {
        item,
        raw: item.raw,
        text: item.text,
        parsed: false,
        about: null,
        bot: null,
        learned: false,
        active: false,
        date: item.date,
      };
    }
    const about = match[1] ?? "";
    const name = (match[2] ?? "").trim();
    const markerId = match[3];
    const learned = match[4] !== undefined;
    const bot = markerId === undefined ? resolveName(lookup.roster, name) : markerId;
    const active = bot !== null && lookup.live.has(bot);
    const displayName = bot === null ? name : nameOf(lookup, bot, name);
    return {
      item,
      raw: item.raw,
      text: ruleText(about, displayName),
      parsed: true,
      about,
      bot,
      learned,
      active,
      date: item.date,
    };
  });
}

export function normalizedRoutingNames(source: string, names: ReadonlyMap<string, string>): string {
  return source
    .split("\n")
    .map((line) => {
      const match = MARKER_LINE.exec(line);
      if (match === null) return line;
      const id = match[4];
      const current = id === undefined ? undefined : names.get(id);
      if (current === undefined || current.length === 0) return line;
      if ((match[2] ?? "").trim() === current) return line;
      return `${match[1] ?? ""}${current}${match[3] ?? ""}`;
    })
    .join("\n");
}

function resolveName(roster: readonly TeamRosterMember[], name: string): string | null {
  const lower = name.trim().toLowerCase();
  const byId = roster.find((member) => member.id.toLowerCase() === lower);
  if (byId !== undefined) return byId.id;
  const byName = roster.find((member) => member.name.toLowerCase() === lower);
  return byName?.id ?? null;
}

function findSameRule(entries: readonly RoutingEntry[], about: string): RoutingEntry | null {
  let best: RoutingEntry | null = null;
  let bestScore = 0;
  for (const entry of entries) {
    if (!entry.active || !entry.parsed || entry.about === null) continue;
    const score = ruleSimilarity(about, entry.about);
    if (score >= SAME_RULE_SIMILARITY && score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}

function assertFits(previous: string, next: string, lookup: TeamLookup): void {
  const before = entriesOf(previous, lookup);
  const after = entriesOf(next, lookup);
  const beforeTokens = tokensOf(before);
  const afterTokens = tokensOf(after);
  if (
    (after.length > ROUTING_RULE_CAP && after.length >= before.length) ||
    (afterTokens > ROUTING_TOKEN_CAP && afterTokens >= beforeTokens)
  ) {
    throw new MethodError("conflict", "Routing rules are full. Remove a rule first.");
  }
}

function tokensOf(entries: readonly RoutingEntry[]): number {
  return estimateTokens(entries.map((entry) => entry.text).join("\n"));
}

function viewOf(db: DatabaseSync, teamId: string, source: string): TeamRoutingView {
  const lookup = lookupFor(db, teamId);
  const entries = entriesOf(source, lookup);
  const rules: TeamRoutingRule[] = entries.map((entry) => ({
    text: entry.text,
    about: entry.parsed ? entry.about : null,
    bot: entry.parsed ? entry.bot : null,
    learned: entry.parsed ? entry.learned : false,
    active: entry.active,
    date: entry.date,
  }));
  return {
    rules,
    tokens: tokensOf(entries),
    cap: ROUTING_TOKEN_CAP,
    max: ROUTING_RULE_CAP,
  };
}

function lineFor(rule: { readonly about: string; readonly bot: string; readonly learned: boolean }, name: string, date: string): string {
  return `- Posts like "${rule.about}" are answered by ${name} [bot:${rule.bot}${rule.learned ? " learned" : ""}] (as of ${date})`;
}

function ruleText(about: string, name: string): string {
  const keywords = patternKeywords(about);
  return keywords === null
    ? `Posts like "${about}" are answered by ${name}`
    : `Posts matching keywords "${about}" are answered by ${name}`;
}

function displayRule(rule: { readonly about: string; readonly bot: string }, lookup: TeamLookup): string {
  return ruleText(rule.about, nameOf(lookup, rule.bot));
}

function refOf(entry: RoutingEntry): TeamRoutingRuleRef {
  return { about: entry.about ?? "", bot: entry.bot ?? "", learned: entry.learned };
}

function keyOf(key: string): string {
  return `${KEY_PREFIX}${key}`;
}

function duplicateRule(): MethodError {
  return new MethodError("conflict", "That rule already exists.");
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function today(host: Pick<RoutingViewHost, "now">): string {
  return host.now().toISOString().slice(0, 10);
}

function readState(host: Pick<RoutingViewHost, "db" | "dataDir">, teamId: string): TeamFiles {
  const folder = teamMemoryFolder(host.dataDir, teamId);
  const lookup = lookupFor(host.db, teamId);
  return {
    source: normalizedRoutingNames(readMemoryText(folder, "routing.md"), lookup.names),
    superseded: readMemoryText(folder, "superseded.md"),
  };
}

function writeFiles(
  host: Pick<RoutingViewHost, "db" | "dataDir">,
  teamId: string,
  previous: TeamFiles,
  next: TeamFiles,
): boolean {
  const folder = teamMemoryFolder(host.dataDir, teamId);
  if (next.superseded !== previous.superseded && !writeMemoryText(folder, "superseded.md", next.superseded)) {
    return false;
  }
  const lookup = lookupFor(host.db, teamId);
  const source = normalizedRoutingNames(next.source, lookup.names);
  if (source !== readMemoryText(folder, "routing.md") && !writeMemoryText(folder, "routing.md", source)) {
    return false;
  }
  return true;
}

function rewriteItemLine(source: string, item: MemoryItem, line: string): string {
  const lines = source.split("\n");
  return [...lines.slice(0, item.firstLine), line, ...lines.slice(item.lastLine + 1)].join("\n");
}

function insertRoutingRow(
  host: Pick<RoutingViewHost, "db" | "hub" | "now">,
  teamId: string,
  rowId: string,
  authorBotId: string | null,
  body: string,
  teamRouting: TeamRoutingEvent,
): void {
  const now = host.now().toISOString();
  withTransaction(host.db, () => {
    insertMessage(host.db, {
      id: rowId,
      conversationId: teamId,
      kind: "event",
      authorBotId,
      turnId: null,
      text: body,
      data: { type: "team-routing", teamRouting },
      createdAt: now,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: rowId, createdAt: now });
  });
  host.hub.flush();
}

function markUndone(host: Pick<RoutingViewHost, "db" | "hub" | "now">, teamId: string, undo: UndoRow): void {
  const now = host.now().toISOString();
  const next = { ...undo.data, teamRouting: { ...undo.event, undone: true } };
  withTransaction(host.db, () => {
    host.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(next), undo.messageId);
    appendEvent(host.db, { type: "message", ref: undo.messageId, createdAt: now });
  });
  host.hub.flush();
}

function dataRecord(row: Row): Record<string, unknown> {
  const raw = textOrNull(row, "data");
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function learnFromCorrection(host: RoutingLearningHost, teamId: string, postId: string): Promise<void> {
  const work = Promise.resolve()
    .then(() =>
      serial(teamId, () => {
        learnLocked(host, teamId, postId);
      }),
    )
    .then(
      () => undefined,
      (error: unknown) => {
        host.log?.("error", "team routing learn", {
          team: teamId,
          error: error instanceof Error ? error.name : "Error",
        });
      },
    );
  const path = databasePath(host.db);
  let set = path === null ? pendingByDb.get(host.db) : pendingByPath.get(path);
  if (set === undefined) {
    set = new Set<Promise<void>>();
    if (path === null) pendingByDb.set(host.db, set);
    else pendingByPath.set(path, set);
  }
  set.add(work);
  void work.then(() => {
    set.delete(work);
    if (set.size === 0) {
      if (path === null) pendingByDb.delete(host.db);
      else pendingByPath.delete(path);
    }
  });
  return work;
}


export async function routingLearned(db: DatabaseSync): Promise<void> {
  const path = databasePath(db);
  for (;;) {
    const pending = path === null ? pendingByDb.get(db) : pendingByPath.get(path);
    if (pending === undefined || pending.size === 0) return;
    await Promise.all([...pending]);
  }
}

function databasePath(db: DatabaseSync): string | null {
  try {
    const rows = db.prepare("PRAGMA database_list").all();
    for (const row of rows) {
      if (text(row, "name") !== "main") continue;
      const file = textOrNull(row, "file");
      return file !== null && file.length > 0 ? file : null;
    }
  } catch {
    return null;
  }
  return null;
}

function learnLocked(host: RoutingLearningHost, teamId: string, postId: string): void {
  if (host.dataDir === undefined) return;
  const team = host.db.prepare("SELECT id FROM conversations WHERE id = ? AND kind = 'team'").get(teamId);
  if (team === undefined) return;
  const row = readTeamRouteLogPost(host.db, postId);
  if (row === null || row.conversation !== teamId) return;
  const message = host.db.prepare("SELECT text, data FROM messages WHERE id = ? AND kind = 'user'").get(row.post);
  if (message === undefined) return;
  const postText = text(message, "text");
  const hasReply = typeof dataRecord(message)["replyTo"] === "string";
  const last = row.corrections.at(-1);
  if (last === undefined) return;
  const firstAnswerers = row.roles.filter((item) => item.role === "answer").map((item) => item.bot);
  const about = aboutOf(postText, row.context.members);
  const pattern = patternOf(postText, row.context.members);
  const lookup = lookupFor(host.db, teamId);
  if (!last.dropped && firstAnswerers.includes(last.bot)) {
    revertRuleFromCorrection(host, teamId, row, postText, about, pattern, hasReply, firstAnswerers, lookup);
    return;
  }
  if (last.dropped || firstAnswerers.includes(last.bot)) return;
  if (!lookup.live.has(last.bot)) return;
  if (!teaches(row, postText, about, hasReply) || pattern === null) return;
  applyLearnedRule(host, teamId, last.bot, pattern, lookup);
}

function revertRuleFromCorrection(
  host: RoutingLearningHost,
  teamId: string,
  row: TeamRouteLogRow,
  postText: string,
  about: string,
  pattern: string | null,
  hasReply: boolean,
  firstAnswerers: readonly string[],
  lookup: TeamLookup,
): void {
  const dataDir = host.dataDir;
  if (dataDir === undefined) return;
  const earlier = [
    ...new Set(
      row.corrections
        .slice(0, -1)
        .map((item) => item.bot)
        .filter((bot) => !firstAnswerers.includes(bot)),
    ),
  ];
  if (earlier.length === 0) return;
  if (!teaches(row, postText, about, hasReply)) return;
  const state = readState({ db: host.db, dataDir }, teamId);
  const entries = entriesOf(state.source, lookup);
  const same = findSameRule(entries, pattern ?? about) ?? (pattern === null ? null : findSameRule(entries, about));
  if (same === null || !same.learned || same.about === null || same.bot === null || !earlier.includes(same.bot)) return;
  const date = today(host);
  const retired = retireItem(state.source, same.item.index, date, "removed");
  if (retired === null) return;
  if (
    !writeFiles({ db: host.db, dataDir }, teamId, state, {
      source: retired.facts,
      superseded: appendLine(state.superseded, retired.line),
    })
  ) {
    throw new Error("routing file not written");
  }
  dropCorrections(host.db, teamId, [same.about]);
}

function teaches(row: TeamRouteLogRow, postText: string, about: string, hasReply: boolean): boolean {
  if (row.context.named.length !== 0 || row.context.quotedAuthor !== null) return false;
  if (hasReply) return false;
  if (contentWords(about).length < 2) return false;
  if (containsSecret(postText)) return false;
  return true;
}

function applyLearnedRule(
  host: RoutingLearningHost,
  teamId: string,
  bot: string,
  about: string,
  lookup: TeamLookup,
): void {
  const dataDir = host.dataDir;
  if (dataDir === undefined) return;
  const date = today({ now: host.now });
  const files = { db: host.db, dataDir };
  const state = readState(files, teamId);
  const entries = entriesOf(state.source, lookup);
  const same = findSameRule(entries, about);
  if (same !== null) {
    if (same.bot === bot) {
      if (!same.learned || same.about === null) return;
      if (same.date === date) return;
      const line = lineFor({ about: same.about, bot, learned: true }, nameOf(lookup, bot), date);
      const next = { source: rewriteItemLine(state.source, same.item, line), superseded: state.superseded };
      if (!writeFiles(files, teamId, state, next)) {
        throw new Error("routing file not written");
      }
      return;
    }
    if (!same.learned) return;
  }
  const plan = planLearnedAdd(lookup, state, { about, bot, date }, same);
  if (plan === null) return;
  if (!writeFiles(files, teamId, state, plan)) {
    throw new Error("routing file not written");
  }
}

function planLearnedAdd(
  lookup: TeamLookup,
  state: TeamFiles,
  rule: { readonly about: string; readonly bot: string; readonly date: string },
  same: RoutingEntry | null,
): TeamFiles | null {
  let source = state.source;
  let superseded = state.superseded;
  if (same !== null) {
    if (same.about === null || same.bot === null) return null;
    const retired = retireItem(source, same.item.index, rule.date, "learned");
    if (retired === null) return null;
    source = retired.facts;
    superseded = appendLine(superseded, retired.line);
  }
  const line = lineFor({ about: rule.about, bot: rule.bot, learned: true }, nameOf(lookup, rule.bot), rule.date);
  source = appendLine(source, line);
  for (;;) {
    const entries = entriesOf(source, lookup);
    if (entries.length <= ROUTING_RULE_CAP && tokensOf(entries) <= ROUTING_TOKEN_CAP) {
      return { source, superseded };
    }
    const newest = entries.at(-1);
    const candidates = entries.filter(
      (entry) =>
        entry.active &&
        entry.parsed &&
        entry.learned &&
        entry.about !== null &&
        entry.bot !== null &&
        !(newest !== undefined && entry.item.index === newest.item.index && entry.raw === line),
    );
    if (candidates.length === 0) return null;
    candidates.sort((left, right) => {
      const a = left.date ?? "";
      const b = right.date ?? "";
      if (a !== b) return a < b ? -1 : 1;
      return left.item.index - right.item.index;
    });
    const victim = candidates[0];
    if (victim === undefined) return null;
    const retired = retireItem(source, victim.item.index, rule.date, "learned");
    if (retired === null) return null;
    source = retired.facts;
    superseded = appendLine(superseded, retired.line);
  }
}

function dropCorrections(db: DatabaseSync, teamId: string, selection: readonly string[] | "all"): void {
  try {
    if (selection === "all") {
      const rows = db
        .prepare("SELECT id, corrections FROM team_route_log WHERE conversation_id = ? AND corrections <> '[]'")
        .all(teamId);
      for (const row of rows) {
        const current = json(row, "corrections") as TeamRouteLogCorrection[];
        if (current.length === 0 || current.every((item) => item.dropped === true)) continue;
        const next = current.map((item) => (item.dropped === true ? item : { ...item, dropped: true as const }));
        db.prepare("UPDATE team_route_log SET corrections = ? WHERE id = ?").run(JSON.stringify(next), text(row, "id"));
      }
      return;
    }
    const targets = selection
      .map((about) => ({ about, terms: new Set(routingTerms(about)), keywords: patternKeywords(about) }))
      .filter((target) => target.terms.size > 0);
    if (targets.length === 0) return;
    const rows = db
      .prepare("SELECT id, post_id, context, corrections FROM team_route_log WHERE conversation_id = ? AND corrections <> '[]'")
      .all(teamId);
    for (const row of rows) {
      const corrections = json(row, "corrections") as TeamRouteLogCorrection[];
      if (corrections.length === 0) continue;
      const context = json(row, "context") as TeamRouteLogContext;
      const message = db.prepare("SELECT text FROM messages WHERE id = ? AND kind = 'user'").get(text(row, "post_id"));
      const postText = message === undefined ? context.post : text(message, "text");
      const about = aboutOf(postText, context.members);
      const terms = routingTerms(about);
      if (terms.length === 0) continue;
      const rowPattern = patternOf(postText, context.members);
      const dropped = targets.some((target) =>
        target.keywords !== null
          ? ruleMatches(target.about, postText, context.members) ||
            (rowPattern !== null && ruleSimilarity(target.about, rowPattern) >= SAME_RULE_SIMILARITY) ||
            similarity(target.terms, terms) >= SAME_RULE_SIMILARITY
          : similarity(target.terms, terms) >= SAME_RULE_SIMILARITY,
      );
      if (!dropped) continue;
      if (corrections.every((item) => item.dropped === true)) continue;
      const next = corrections.map((item) => (item.dropped === true ? item : { ...item, dropped: true as const }));
      db.prepare("UPDATE team_route_log SET corrections = ? WHERE id = ?").run(JSON.stringify(next), text(row, "id"));
    }
  } catch {
    return;
  }
}

