import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  MAX_CHAIN_ENTRIES,
  type ChainEntry,
  type ConnectorAuth,
  type KeyField,
  type Schedule,
  type ToolRule,
  type Worker,
  type WorkerLinks,
} from "@chaeyn/classify-protocol";

export interface ImportAccount {
  readonly id: string;
  readonly provider: string;
  readonly models: readonly string[];
}

export interface PlannedBot {
  readonly sourceId: string;
  readonly id: string;
  readonly name: string;
  readonly chain: readonly ChainEntry[];
  readonly unmatched: readonly string[];
}

export interface PlannedFile {
  readonly sourceId: string;
  readonly destination: string;
  readonly bytes: Buffer;
  readonly origins: readonly string[];
}

export interface PlannedRoutine {
  readonly sourceId: string;
  readonly id: string;
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly schedule: Schedule;
  readonly enabled: boolean;
}

export interface PlannedConversation {
  readonly sourceId: string;
  readonly id: string;
  readonly botId: string;
  readonly kind: "team" | "worker";
  readonly title: string;
  readonly members?: readonly string[];
}

export interface PlannedWorker {
  readonly sourceId: string;
  readonly id: string;
  readonly botId: string;
  readonly conversationSource: string;
  readonly kind: Worker["kind"];
  readonly status: Worker["status"];
  readonly title: string;
  readonly prompt: string;
  readonly engine: string | null;
  readonly progress: string | null;
  readonly links: WorkerLinks | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly transcriptConversationId: string | null;
}

export interface PlannedMedia {
  readonly sourceId: string;
  readonly absolute: string;
  readonly hash: string;
  readonly name: string;
  readonly type: string;
  readonly conversationSource: string | null;
}

export interface Skipped {
  readonly kind: string;
  readonly sourceId: string;
  readonly reason: string;
}

export interface KnownConnector {
  readonly id: string;
  readonly pluginId: string | null;
  readonly transport: "http" | "stdio";
  readonly url: string | null;
  readonly command: string | null;
  readonly args: string | null;
  readonly cwd: string | null;
  readonly labels: readonly string[];
}

export interface ImportFacts {
  readonly connectors: readonly KnownConnector[];
  readonly sources: ReadonlySet<string>;
  readonly accountIds: ReadonlySet<string>;
}

export type PlannedTarget =
  | { readonly transport: "http"; readonly url: string }
  | {
      readonly transport: "stdio";
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string | null;
    };

export interface PlannedConnection {
  readonly sourceId: string;
  readonly id: string;
  readonly label: string;
}

export interface PlannedConnector {
  readonly sourceId: string;
  readonly id: string;
  readonly title: string;
  readonly catalogPlugin: string | null;
  readonly auth: ConnectorAuth;
  readonly keyFields: readonly KeyField[];
  readonly toolRules: readonly ToolRule[];
  readonly enabled: boolean;
  readonly connection: PlannedConnection | null;
  readonly target: PlannedTarget;
}

export type PlannedMessageKind = "user" | "assistant" | "step" | "event" | "card";

export interface PlannedMessage {
  readonly sourceId: string;
  readonly id: string;
  readonly botId: string;
  readonly kind: PlannedMessageKind;
  readonly text: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly turnSourceId: string | null;
  readonly createdAt: string;
  readonly raw: string;
}

export interface PlannedAttempt {
  readonly account: string;
  readonly accountLabel: string;
  readonly model: string;
  readonly outcome: "failed";
  readonly error: string;
}

export interface PlannedTurn {
  readonly sourceId: string;
  readonly id: string;
  readonly botId: string;
  readonly trigger: "user";
  readonly status: "error";
  readonly startedAt: string;
  readonly endedAt: string;
  readonly attempts: readonly PlannedAttempt[];
  readonly error: string;
}

export interface PlannedReaction {
  readonly sourceId: string;
  readonly messageId: string;
  readonly actor: string;
  readonly emoji: string;
  readonly createdAt: string;
}

interface ImportCount {
  readonly source: number;
  readonly imported: number;
}

interface ImportCounts {
  readonly bots: ImportCount;
  readonly messages: ImportCount;
  readonly cards: ImportCount;
  readonly routines: ImportCount;
  readonly teams: ImportCount;
  readonly files: ImportCount;
  readonly media: ImportCount;
  readonly connectors: ImportCount;
}

export interface ImportPlan {
  readonly bots: readonly PlannedBot[];
  readonly routines: readonly PlannedRoutine[];
  readonly conversations: readonly PlannedConversation[];
  readonly workers: readonly PlannedWorker[];
  readonly media: readonly PlannedMedia[];
  readonly files: readonly PlannedFile[];
  readonly connectors: readonly PlannedConnector[];
  readonly transcripts: readonly PlannedTranscript[];
  readonly skipped: readonly Skipped[];
  readonly counts: ImportCounts;
}

export interface PlannedTranscript {
  readonly botId: string;
  readonly messages: readonly PlannedMessage[];
  readonly turns: readonly PlannedTurn[];
  readonly reactions: readonly PlannedReaction[];
}

export const REPORT_SOURCE_ID = "report";

export function importFolderName(now: string): string {
  const parsed = new Date(now);
  if (Number.isNaN(parsed.getTime())) throw new Error("now is not a time");
  return `import/openclaw-${parsed.toISOString().slice(0, 10)}`;
}

export function isInsideDirectory(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function matchChain(
  refs: readonly string[],
  accounts: readonly ImportAccount[],
): { readonly chain: readonly ChainEntry[]; readonly unmatched: readonly string[]; readonly overflow: readonly string[] } {
  const chain: ChainEntry[] = [];
  const unmatched: string[] = [];
  const overflow: string[] = [];
  for (const ref of refs) {
    const matched = matchRef(ref, accounts);
    if (matched === undefined) {
      unmatched.push(ref);
      continue;
    }
    if (chain.length >= MAX_CHAIN_ENTRIES) {
      overflow.push(ref);
      continue;
    }
    chain.push(matched);
  }
  return { chain, unmatched, overflow };
}

export interface NamedCount {
  readonly kind: string;
  readonly source: number;
  readonly imported: number;
}

export interface CountSkip {
  readonly kind: string;
  readonly item: string;
  readonly reason: string;
}

export function renderReport(plan: ImportPlan): string {
  const lines = [
    "# OpenClaw import",
    "",
    "| | source | imported |",
    "| --- | ---: | ---: |",
    countLine("bots", plan.counts.bots),
    countLine("messages", plan.counts.messages),
    countLine("cards", plan.counts.cards),
    countLine("routines", plan.counts.routines),
    countLine("teams", plan.counts.teams),
    countLine("files", plan.counts.files),
    countLine("media", plan.counts.media),
    countLine("connectors", plan.counts.connectors),
    "",
    "## Skipped",
    "",
  ];
  const skipped = [...plan.skipped].sort(compareSkipped);
  for (const item of skipped) lines.push(skippedLine(item.kind, item.sourceId, item.reason));
  return `${lines.join("\n")}\n`;
}

export function renderCountReport(counts: readonly NamedCount[], skipped: readonly CountSkip[]): string {
  const lines = [
    "| Kind | Source | Imported |",
    "| --- | --- | --- |",
    ...counts.map((count) => `| ${count.kind} | ${String(count.source)} | ${String(count.imported)} |`),
    "",
    "Skipped:",
  ];
  const items = [...skipped].sort(compareCountSkip);
  if (items.length === 0) lines.push("");
  else for (const item of items) lines.push(skippedLine(item.kind, item.item, item.reason));
  return `${lines.join("\n")}\n`;
}

export function sourceKey(kind: string, sourceId: string): string {
  return `${kind}\n${sourceId}`;
}

function countLine(name: string, count: ImportCount): string {
  return `| ${name} | ${String(count.source)} | ${String(count.imported)} |`;
}

function skippedLine(kind: string, item: string, reason: string): string {
  return `- ${kind} ${item}: ${reason}`;
}

function compareCountSkip(left: CountSkip, right: CountSkip): number {
  return compareText(left.kind, right.kind) || compareText(left.item, right.item) || compareText(left.reason, right.reason);
}

function compareSkipped(left: Skipped, right: Skipped): number {
  return compareCountSkip(
    { kind: left.kind, item: left.sourceId, reason: left.reason },
    { kind: right.kind, item: right.sourceId, reason: right.reason },
  );
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function matchRef(ref: string, accounts: readonly ImportAccount[]): ChainEntry | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) return undefined;
  const provider = ref.slice(0, slash);
  const modelId = ref.slice(slash + 1);
  const matches = accounts.filter((account) => account.provider === provider && account.models.includes(modelId));
  const chosen = matches.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))[0];
  if (chosen === undefined) return undefined;
  return { account: chosen.id, model: modelId };
}
