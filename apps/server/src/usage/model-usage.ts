import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Conversation, TurnUsage, UsageKind } from "@chaeyn/classify-protocol";
import { recordAccountUsage } from "../accounts/usage.js";
import { int } from "../db/rows.js";
import type { TurnTrigger } from "../db/schema.js";
import type { CacheTtl, ModelEvent, ModelRequest, Provider, ProviderAccount, ProviderCallOptions, Usage } from "../providers/types.js";

export type ModelCall = {
  readonly kind: UsageKind;
  readonly bot: string | null;
  readonly conversation: string | null;
  readonly turn?: string;
  readonly teamPost?: string;
};

type ModelUsage = Usage & { readonly costUsd?: number };

type UsageReport = ModelCall & {
  readonly account: string;
  readonly model: string;
  readonly wire: string;
  readonly at: string;
};

type UsageMeter = ModelCall & {
  readonly db: DatabaseSync;
  readonly now: () => Date;
};

export function turnUsageKind(trigger: TurnTrigger): UsageKind {
  if (trigger === "routine") return "routine";
  if (trigger === "wake") return "check-in";
  return "chat";
}

export type WakeOrigin = "check-in" | "greeting" | "team-report";

export function turnCacheTtl(trigger: TurnTrigger, kind: Conversation["kind"], wake?: WakeOrigin): CacheTtl {
  if (trigger === "routine") return "5m";
  if (trigger === "wake" && wake !== "check-in") return "5m";
  return kind === "main" || kind === "team" || kind === "seat" ? "1h" : "5m";
}

export function recordModelUsage(db: DatabaseSync, report: UsageReport, usage: ModelUsage): void {
  db.prepare(
    `INSERT INTO model_usage (kind, turn_id, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd, team_post_id, created_at)
     VALUES (
       ?, (SELECT id FROM turns WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE(?, (SELECT team_post_id FROM turns WHERE id = ?)), ?
     )`,
  ).run(
    report.kind,
    report.turn ?? null,
    report.bot,
    report.conversation,
    report.account,
    report.model,
    report.wire,
    whole(usage.input),
    usage.cacheRead === null ? null : whole(usage.cacheRead),
    usage.cacheWrite === null ? null : whole(usage.cacheWrite),
    whole(usage.output),
    usage.costUsd === undefined || !Number.isFinite(usage.costUsd) || usage.costUsd < 0 ? null : usage.costUsd,
    report.teamPost ?? null,
    report.turn ?? null,
    report.at,
  );
}

export async function* meteredStream(
  meter: UsageMeter,
  loaded: { readonly provider: Provider; readonly account: ProviderAccount },
  request: ModelRequest,
  options: ProviderCallOptions,
): AsyncGenerator<ModelEvent> {
  const { db, now, ...call } = meter;
  const keyed: ModelRequest = request.cacheKey === undefined
    ? { ...request, cacheKey: backgroundCacheKey(call.kind, request.system) }
    : request;
  const report = { ...call, account: loaded.account.id, model: request.model, wire: loaded.account.wire };
  const streamOptions: ProviderCallOptions = {
    ...options,
    onUsage: (windows) => {
      recordAccountUsage(db, loaded.account.id, windows, now().toISOString());
      options.onUsage?.(windows);
    },
  };
  for await (const event of loaded.provider.stream(keyed, loaded.account, streamOptions)) {
    if (event.type === "usage") recordModelUsage(db, { ...report, at: now().toISOString() }, event);
    yield event;
  }
}

function backgroundCacheKey(kind: UsageKind, system: string | undefined): string {
  return createHash("sha256").update(`background\0${kind}\0${system ?? ""}`).digest("hex").slice(0, 32);
}

function whole(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function readTurnUsage(db: DatabaseSync, turnId: string): TurnUsage | null {
  const row = db
    .prepare(
      `SELECT count(*) AS reports, sum(input) AS input, sum(cache_read) AS cache_read, sum(cache_write) AS cache_write, sum(output) AS output
       FROM model_usage WHERE turn_id = ?`,
    )
    .get(turnId);
  if (row === undefined || int(row, "reports") === 0) return null;
  return {
    input: int(row, "input"),
    cacheRead: row["cache_read"] === null ? null : int(row, "cache_read"),
    cacheWrite: row["cache_write"] === null ? null : int(row, "cache_write"),
    output: int(row, "output"),
    reports: int(row, "reports"),
  };
}
