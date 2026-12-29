import type {
  TeamPostRole,
  TeamRouteLogRow,
  TeamRouteRouting,
  TeamRouteRoutingCorrection,
  TeamRouteRoutingRule,
} from "@chaeyn/classify-protocol";
import { parse, teamRouteLogRow } from "@chaeyn/classify-protocol";
import { estimateTokens } from "../../loop/tokens.js";
import { aboutOf, contentWords, patternOf, routingTerms, similarity, stripped } from "../../memory/routing-match.js";
import { containsSecret } from "../../tools/redact.js";
import type { TeamRouteInput } from "../team-route.js";
import type { TeamPostFacts } from "../teams.js";

const RE_MENTION_WINDOW_MS = 5 * 60 * 1000;
const REPEAT_SIMILARITY = 0.6;
const POST_LIMIT = 2000;
const ROUTING_RULE_CAP = 20;
const ROUTING_TOKEN_CAP = 600;
const ROUTING_CORRECTION_CAP = 5;
const CONFLICT_SIMILARITY = 0.6;

type ReplayLabelSource = "labels" | "correction" | "re-mention";

interface ReplayLabel {
  readonly bot: string;
  readonly source: ReplayLabelSource;
}

export interface ReplayRow {
  readonly number: number;
  readonly row: TeamRouteLogRow;
  readonly label: ReplayLabel | null;
}

export type ReplayArm = "A" | "B" | "C" | "D";

export type ReplayBackend = "rules" | "jev";

interface ReplayOutcomeArms {
  readonly A: readonly string[];
  readonly B: readonly string[];
  readonly C: readonly string[];
  readonly D: readonly string[];
  readonly A2?: readonly string[];
}

export interface ReplayOutcome {
  readonly backend: ReplayBackend;
  readonly number: number;
  readonly arms: ReplayOutcomeArms;
}

export interface ReplayContribution {
  readonly number: number;
  readonly position: number;
  readonly about: string;
  readonly ruleAbout: string;
  readonly bot: string;
  readonly from: readonly string[];
  readonly ruleLine: string;
}

export function parseReplayJsonl(content: string): TeamRouteLogRow[] {
  const rows: TeamRouteLogRow[] = [];
  const lines = content.split("\n");
  for (const [index, line] of lines.entries()) {
    const raw = line.trim();
    if (raw.length === 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`TEAM_ROUTE_REPLAY line ${String(index + 1)}: invalid JSON`);
    }
    const parsed = parse(teamRouteLogRow, value);
    if (!parsed.ok) {
      const detail = parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
      throw new Error(`TEAM_ROUTE_REPLAY line ${String(index + 1)}: ${detail}`);
    }
    rows.push(parsed.value);
  }
  return rows;
}

export function answerersOf(roles: readonly { readonly bot: string; readonly role: TeamPostRole }[]): string[] {
  return roles
    .filter((entry) => entry.role === "answer")
    .map((entry) => entry.bot)
    .sort();
}

export function effectiveCorrection(row: TeamRouteLogRow): string | null {
  const last = row.corrections.at(-1);
  if (last === undefined || last.dropped === true) return null;
  if (row.roles.some((entry) => entry.role === "answer" && entry.bot === last.bot)) return null;
  return last.bot;
}

function timestampValue(iso: string): number {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}

export function timeOrder(rows: readonly ReplayRow[]): ReplayRow[] {
  return [...rows].sort((left, right) => {
    const a = timestampValue(left.row.createdAt);
    const b = timestampValue(right.row.createdAt);
    if (a !== b) return a < b ? -1 : 1;
    return left.number - right.number;
  });
}

function orderedLogRows(
  rows: readonly TeamRouteLogRow[],
): { readonly row: TeamRouteLogRow; readonly index: number }[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = timestampValue(left.row.createdAt);
      const b = timestampValue(right.row.createdAt);
      if (a !== b) return a < b ? -1 : 1;
      return left.index - right.index;
    });
}

function rolesWithCorrections(
  roles: TeamRouteLogRow["roles"],
  corrections: TeamRouteLogRow["corrections"],
): { readonly bot: string; readonly role: TeamPostRole }[] {
  let current: { readonly bot: string; readonly role: TeamPostRole }[] = roles.map((entry) => ({
    bot: entry.bot,
    role: entry.role,
  }));
  for (const correction of corrections) {
    const bot = correction.bot;
    current = [
      { bot, role: "answer" },
      ...current
        .filter((entry) => entry.bot !== bot)
        .map((entry) => (entry.role === "answer" ? { bot: entry.bot, role: "read" as const } : entry)),
    ];
  }
  return current;
}

function clippedPost(text: string): string {
  return text.length <= POST_LIMIT ? text : `${text.slice(0, POST_LIMIT)}…`;
}

function refersTo(p1: TeamRouteLogRow, p2: TeamRouteLogRow): boolean {
  const p1Text = stripped(clippedPost(p1.context.post), p1.context.members);
  const p2Text = stripped(clippedPost(p2.context.post), p2.context.members);
  if (p1Text.length > 0 && p2Text.length > 0 && p1Text.toLowerCase() === p2Text.toLowerCase()) return true;
  const p1Terms = routingTerms(p1Text);
  const p2Terms = routingTerms(p2Text);
  const p2Set = new Set(p2Terms);
  let shared = 0;
  for (const term of p1Terms) {
    if (p2Set.has(term)) shared += 1;
  }
  if (shared >= 2 && similarity(p1Terms, p2Terms) >= REPEAT_SIMILARITY) return true;
  if (!/[\p{L}\p{N}]/u.test(p2Text)) return true;
  return false;
}

function reMentionApplies(p1: TeamRouteLogRow, p2: TeamRouteLogRow): boolean {
  if (p2.context.named.length !== 1) return false;
  const target = p2.context.named[0];
  if (target === undefined) return false;
  if (p1.context.named.length !== 0 || p1.context.quotedAuthor !== null) return false;
  const roles = rolesWithCorrections(p1.roles, p1.corrections);
  if (roles.some((entry) => entry.bot === target && (entry.role === "answer" || entry.role === "work"))) {
    return false;
  }
  const p1Time = Date.parse(p1.createdAt);
  const p2Time = Date.parse(p2.createdAt);
  if (!Number.isFinite(p1Time) || !Number.isFinite(p2Time)) return false;
  const age = p2Time - p1Time;
  if (age < 0 || age > RE_MENTION_WINDOW_MS) return false;
  return refersTo(p1, p2);
}

export function reMentionLabels(rows: readonly TeamRouteLogRow[]): Map<string, string> {
  const groups = new Map<string, TeamRouteLogRow[]>();
  for (const item of orderedLogRows(rows)) {
    const list = groups.get(item.row.conversation);
    if (list === undefined) groups.set(item.row.conversation, [item.row]);
    else list.push(item.row);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    for (let index = 1; index < group.length; index += 1) {
      const p1 = group[index - 1];
      const p2 = group[index];
      if (p1 === undefined || p2 === undefined) continue;
      if (!reMentionApplies(p1, p2)) continue;
      const target = p2.context.named[0];
      if (target !== undefined) labels.set(p1.post, target);
    }
  }
  return labels;
}

export function resolveReplayRows(
  rows: readonly TeamRouteLogRow[],
  labels: Readonly<Record<string, string>> = {},
): ReplayRow[] {
  const reMentions = reMentionLabels(rows);
  return rows.map((row, index) => {
    let label: ReplayLabel | null = null;
    if (Object.hasOwn(labels, row.post)) {
      const bot = labels[row.post];
      if (bot !== undefined && bot.length > 0) label = { bot, source: "labels" };
    }
    if (label === null) {
      const bot = effectiveCorrection(row);
      if (bot !== null) label = { bot, source: "correction" };
    }
    if (label === null) {
      const bot = reMentions.get(row.post);
      if (bot !== undefined) label = { bot, source: "re-mention" };
    }
    return { number: index + 1, row, label };
  });
}

function aboutFor(row: TeamRouteLogRow): string {
  return aboutOf(row.context.post, row.context.members);
}

export function teaches(row: TeamRouteLogRow, bot: string): boolean {
  const context = row.context;
  if (context.named.length !== 0 || context.quotedAuthor !== null) return false;
  if (!context.members.some((member) => member.id === bot)) return false;
  const about = aboutFor(row);
  if (contentWords(about).length < 2) return false;
  if (patternOf(clippedPost(context.post), context.members) === null) return false;
  if (containsSecret(context.post)) return false;
  return true;
}

export function contributionsOf(rows: readonly ReplayRow[]): ReplayContribution[] {
  const ordered = timeOrder(rows);
  const contributions: ReplayContribution[] = [];
  for (const [position, entry] of ordered.entries()) {
    const label = entry.label;
    if (label === null) continue;
    if (!teaches(entry.row, label.bot)) continue;
    const context = entry.row.context;
    const about = aboutFor(entry.row);
    const ruleAbout = patternOf(clippedPost(context.post), context.members);
    if (ruleAbout === null) continue;
    const from = entry.row.roles
      .filter((item) => item.role === "answer")
      .map((item) => item.bot)
      .slice(0, 6);
    const name = context.members.find((member) => member.id === label.bot)?.name ?? label.bot;
    contributions.push({
      number: entry.number,
      position,
      about,
      ruleAbout,
      bot: label.bot,
      from,
      ruleLine: `Posts matching keywords "${ruleAbout}" are answered by ${name}`,
    });
  }
  return contributions;
}

export function routingFor(
  arm: ReplayArm,
  targetPosition: number,
  contributions: readonly ReplayContribution[],
): TeamRouteRouting | undefined {
  if (arm === "A") return undefined;
  const eligible = contributions
    .filter((item) => arm !== "C" || item.position < targetPosition)
    .sort((left, right) => right.position - left.position);
  const rules: TeamRouteRoutingRule[] = [];
  const lines: string[] = [];
  for (const item of eligible) {
    if (rules.length >= ROUTING_RULE_CAP) break;
    const nextLines = [...lines, item.ruleLine];
    if (estimateTokens(nextLines.join("\n")) > ROUTING_TOKEN_CAP) continue;
    rules.push({ about: item.ruleAbout, bot: item.bot });
    lines.push(item.ruleLine);
  }
  const corrections: TeamRouteRoutingCorrection[] =
    arm === "D"
      ? []
      : eligible.slice(0, ROUTING_CORRECTION_CAP).map((item) => ({
          post: item.about,
          bot: item.bot,
          ...(item.from.length === 0 ? {} : { from: [...item.from] }),
        }));
  if (rules.length === 0 && corrections.length === 0) return undefined;
  return { rules, corrections };
}

export function routeInputFor(row: TeamRouteLogRow, routing?: TeamRouteRouting): TeamRouteInput {
  const context = row.context;
  return {
    post: context.post,
    leader: context.leader,
    members: context.members.map((member) => ({ id: member.id, name: member.name, scope: member.scope })),
    named: [...context.named],
    quotedAuthor: context.quotedAuthor,
    quotedAuthorName: context.quotedAuthorName ?? null,
    quotedText: context.quotedText ?? null,
    comments: (context.comments ?? []).map((entry) => ({
      author: entry.author,
      authorName: entry.authorName,
      quote: entry.quote,
      comment: entry.comment,
    })),
    recent: context.recent.map((line) => ({ author: line.author, text: line.text })),
    ...(routing === undefined ? {} : { routing }),
  };
}

export function factsFor(row: TeamRouteLogRow): TeamPostFacts {
  const context = row.context;
  const comments = context.comments ?? [];
  const commentBotIds = comments.map((entry) => entry.author);
  const members = new Map<string, { botId: string; inSeat: boolean }>();
  for (const botId of commentBotIds) {
    if (botId === null || !context.members.some((member) => member.id === botId)) continue;
    if (!members.has(botId)) members.set(botId, { botId, inSeat: true });
  }
  return {
    roster: context.members,
    leader: context.leader,
    named: context.named,
    quoted: null,
    author: context.quotedAuthor === null ? null : { botId: context.quotedAuthor, inSeat: true },
    comments: comments.map((entry, index) => ({
      source: `log-comment-${String(index + 1)}`,
      quote: entry.quote,
      ...(entry.comment.length === 0 ? {} : { comment: entry.comment }),
      ...(entry.authorName === null ? {} : { author: entry.authorName }),
    })),
    commentBotIds,
    commentMembers: [...members.values()],
  };
}

function sameAnswerers(left: readonly string[], right: readonly string[]): boolean {
  const a = [...left].sort();
  const b = [...right].sort();
  return a.length === b.length && a.every((bot, index) => bot === b[index]);
}

function formatAnswerers(answerers: readonly string[]): string {
  return answerers.length === 0 ? "none" : [...answerers].sort().join(",");
}

function teachingRows(rows: readonly ReplayRow[]): ReplayRow[] {
  const result: ReplayRow[] = [];
  for (const entry of rows) {
    if (entry.label !== null && teaches(entry.row, entry.label.bot)) result.push(entry);
  }
  return result;
}

function hasConflict(target: ReplayRow, teaching: readonly ReplayRow[]): boolean {
  const targetLabel = target.label;
  if (targetLabel === null) return false;
  const targetTerms = routingTerms(aboutFor(target.row));
  return teaching.some((other) => {
    if (other.number === target.number) return false;
    const otherLabel = other.label;
    if (otherLabel === null || otherLabel.bot === targetLabel.bot) return false;
    return similarity(targetTerms, routingTerms(aboutFor(other.row))) >= CONFLICT_SIMILARITY;
  });
}

function rulesPass(rows: readonly ReplayRow[], outcomes: readonly ReplayOutcome[]): boolean {
  if (outcomes.length === 0) return false;
  const byNumber = new Map(outcomes.map((item) => [item.number, item] as const));
  const teaching = teachingRows(rows);
  for (const entry of teaching) {
    const label = entry.label;
    if (label === null) continue;
    const outcome = byNumber.get(entry.number);
    const answerers = outcome === undefined ? [] : outcome.arms.B;
    if (answerers.includes(label.bot)) continue;
    if (!hasConflict(entry, teaching)) return false;
  }
  return true;
}

interface JevPass {
  readonly pass: boolean;
  readonly correctA: number;
  readonly correctB: number;
  readonly controlChanges: number;
  readonly noise: number;
}

function jevPass(rows: readonly ReplayRow[], outcomes: readonly ReplayOutcome[]): JevPass {
  const byNumber = new Map(outcomes.map((item) => [item.number, item] as const));
  let correctA = 0;
  let correctB = 0;
  for (const entry of rows) {
    if (entry.label === null) continue;
    const outcome = byNumber.get(entry.number);
    if (outcome === undefined) continue;
    if (outcome.arms.A.includes(entry.label.bot)) correctA += 1;
    if (outcome.arms.B.includes(entry.label.bot)) correctB += 1;
  }
  let controlChanges = 0;
  for (const entry of rows) {
    if (entry.label !== null) continue;
    const outcome = byNumber.get(entry.number);
    if (outcome === undefined) continue;
    if (!sameAnswerers(outcome.arms.A, outcome.arms.B)) controlChanges += 1;
  }
  let noise = 0;
  for (const entry of rows) {
    const outcome = byNumber.get(entry.number);
    const a2 = outcome?.arms.A2;
    if (outcome === undefined || a2 === undefined) continue;
    if (!sameAnswerers(outcome.arms.A, a2)) noise += 1;
  }
  return {
    pass: correctB >= correctA && controlChanges <= noise,
    correctA,
    correctB,
    controlChanges,
    noise,
  };
}

function armLine(
  rows: readonly ReplayRow[],
  labelled: readonly ReplayRow[],
  control: readonly ReplayRow[],
  byNumber: ReadonlyMap<number, ReplayOutcome>,
  arm: ReplayArm,
): string {
  let correct = 0;
  const wrong: string[] = [];
  for (const entry of labelled) {
    const label = entry.label;
    if (label === null) continue;
    const outcome = byNumber.get(entry.number);
    const answerers = outcome === undefined ? [] : outcome.arms[arm];
    if (answerers.includes(label.bot)) {
      correct += 1;
      continue;
    }
    wrong.push(`row ${String(entry.number)} (got ${formatAnswerers(answerers)}, expected ${label.bot})`);
  }
  const changed: string[] = [];
  for (const entry of control) {
    const outcome = byNumber.get(entry.number);
    if (outcome === undefined) continue;
    if (sameAnswerers(outcome.arms.A, outcome.arms[arm])) continue;
    changed.push(
      `row ${String(entry.number)}: A ${formatAnswerers(outcome.arms.A)} -> ${arm} ${formatAnswerers(outcome.arms[arm])}`,
    );
  }
  const wrongText = wrong.length === 0 ? "none" : wrong.join("; ");
  const changedText = changed.length === 0 ? "0" : `${String(changed.length)} (${changed.join("; ")})`;
  return `arm ${arm}: labelled ${String(correct)} of ${String(labelled.length)}; wrong: ${wrongText}; control changed from A: ${changedText}`;
}

function distributionLine(byNumber: ReadonlyMap<number, ReplayOutcome>, arm: "A" | "B"): string {
  const counts = new Map<string, number>();
  for (const outcome of byNumber.values()) {
    for (const bot of outcome.arms[arm]) counts.set(bot, (counts.get(bot) ?? 0) + 1);
  }
  const entries = [...counts].sort((left, right) => left[0].localeCompare(right[0]));
  const text = entries.length === 0 ? "none" : entries.map(([bot, count]) => `${bot} ${String(count)}`).join(", ");
  return `arm ${arm} answerers: ${text}`;
}

function rowNumbers(rows: readonly ReplayRow[]): string {
  return rows.length === 0 ? "none" : rows.map((entry) => String(entry.number)).join(", ");
}

export function buildReplayReport(input: {
  readonly rows: readonly ReplayRow[];
  readonly outcomes: readonly ReplayOutcome[];
  readonly includeText?: boolean;
}): string {
  const rows = [...input.rows].sort((left, right) => left.number - right.number);
  const labelled = rows.filter((entry) => entry.label !== null);
  const control = rows.filter((entry) => entry.label === null);
  const countSource = (source: ReplayLabelSource): number =>
    labelled.filter((entry) => entry.label?.source === source).length;
  const lines: string[] = [
    "team-route replay",
    `rows: ${String(rows.length)}`,
    `labelled: ${String(labelled.length)} (labels file: ${String(countSource("labels"))}, effective correction: ${String(countSource("correction"))}, re-mention: ${String(countSource("re-mention"))})`,
    `control: ${String(control.length)}`,
  ];
  for (const backend of ["rules", "jev"] as const) {
    const backendOutcomes = input.outcomes.filter((item) => item.backend === backend);
    if (backendOutcomes.length === 0) continue;
    const byNumber = new Map(backendOutcomes.map((item) => [item.number, item] as const));
    lines.push("", `== ${backend} ==`);
    for (const arm of ["A", "B", "C", "D"] as const) {
      lines.push(armLine(rows, labelled, control, byNumber, arm));
    }
    lines.push(distributionLine(byNumber, "A"));
    lines.push(distributionLine(byNumber, "B"));
    const changed = rows.filter((entry) => {
      const outcome = byNumber.get(entry.number);
      return outcome !== undefined && !sameAnswerers(outcome.arms.A, outcome.arms.B);
    });
    lines.push(
      `rows changed A->B: ${String(changed.length)}${changed.length === 0 ? "" : ` (rows: ${rowNumbers(changed)})`}`,
    );
    if (backend === "jev") {
      if (backendOutcomes.some((item) => item.arms.A2 !== undefined)) {
        const noiseRows = rows.filter((entry) => {
          const outcome = byNumber.get(entry.number);
          const a2 = outcome?.arms.A2;
          return outcome !== undefined && a2 !== undefined && !sameAnswerers(outcome.arms.A, a2);
        });
        lines.push(
          `arm A run-to-run noise: ${String(noiseRows.length)}${noiseRows.length === 0 ? "" : ` (rows: ${rowNumbers(noiseRows)})`}`,
        );
      }
      const differences = rows.filter((entry) => {
        const outcome = byNumber.get(entry.number);
        return outcome !== undefined && !sameAnswerers(outcome.arms.B, outcome.arms.D);
      });
      lines.push(
        `arm D equals arm B: ${differences.length === 0 ? "yes" : `no (rows: ${rowNumbers(differences)})`}`,
      );
    }
  }
  const rulesOutcomes = input.outcomes.filter((item) => item.backend === "rules");
  const jevOutcomes = input.outcomes.filter((item) => item.backend === "jev");
  lines.push("", `pass rules: ${rulesPass(rows, rulesOutcomes) ? "yes" : "no"}`);
  if (jevOutcomes.length === 0) {
    lines.push("pass jev: not run");
  } else {
    const summary = jevPass(rows, jevOutcomes);
    lines.push(
      `pass jev: ${summary.pass ? "yes" : "no"} (labelled B ${String(summary.correctB)} vs A ${String(summary.correctA)}; control changes ${String(summary.controlChanges)}; noise ${String(summary.noise)})`,
    );
  }
  if (input.includeText === true) {
    lines.push("", "posts:");
    for (const entry of rows) {
      lines.push(`row ${String(entry.number)}: ${entry.row.context.post}`);
    }
  }
  return lines.join("\n");
}
