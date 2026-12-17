import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../db/database.js";
import type { LoopHost } from "../../loop/engine.js";
import { decideTeamRoute, setTeamRouters } from "../team-route.js";
import {
  answerersOf,
  buildReplayReport,
  contributionsOf,
  factsFor,
  parseReplayJsonl,
  resolveReplayRows,
  routeInputFor,
  routingFor,
  timeOrder,
  type ReplayArm,
  type ReplayBackend,
  type ReplayContribution,
  type ReplayOutcome,
  type ReplayRow,
} from "./replay.test-util.js";

const FILE = process.env["TEAM_ROUTE_REPLAY"] ?? "";
const LABELS_FILE = process.env["TEAM_ROUTE_LABELS"] ?? "";
const KEY = process.env["TYPESAFE_API_KEY"] ?? "";
const INCLUDE_TEXT = process.env["TEAM_ROUTE_REPLAY_TEXT"] === "1";

function parseLabels(content: string): Record<string, string> {
  const value: unknown = JSON.parse(content);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("TEAM_ROUTE_LABELS must be a JSON object");
  }
  const labels: Record<string, string> = {};
  for (const [post, bot] of Object.entries(value)) {
    if (typeof bot !== "string") {
      throw new Error(`TEAM_ROUTE_LABELS entry for ${post} must be a bot id string`);
    }
    labels[post] = bot;
  }
  return labels;
}

function openHost(key: string | null): { readonly db: DatabaseSync; readonly host: LoopHost } {
  const db = openDatabase(":memory:");
  migrate(db);
  const host = {
    db,
    secrets: {
      get: (name: string) => Promise.resolve(name === "typesafe" && key !== null ? key : null),
    },
    fetch: (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => fetch(url, init),
    now: () => new Date(),
  } as unknown as LoopHost;
  return { db, host };
}

async function runBackend(
  backend: ReplayBackend,
  host: LoopHost,
  rows: readonly ReplayRow[],
  positions: ReadonlyMap<number, number>,
  contributions: readonly ReplayContribution[],
): Promise<ReplayOutcome[]> {
  const outcomes: ReplayOutcome[] = [];
  for (const entry of rows) {
    const position = positions.get(entry.number) ?? 0;
    const runArm = async (arm: ReplayArm): Promise<string[]> => {
      const routing = routingFor(arm, position, contributions);
      const input = routeInputFor(entry.row, routing);
      const decision = await decideTeamRoute(host, entry.row.conversation, input, factsFor(entry.row));
      return answerersOf(decision.roles);
    };
    const a = await runArm("A");
    const a2 = backend === "jev" ? await runArm("A") : undefined;
    const b = await runArm("B");
    const c = await runArm("C");
    const d = await runArm("D");
    outcomes.push({
      backend,
      number: entry.number,
      arms: { A: a, B: b, C: c, D: d, ...(a2 === undefined ? {} : { A2: a2 }) },
    });
  }
  return outcomes;
}

describe.skipIf(FILE.length === 0)("team route replay", () => {
  it(
    "replays the stored log with and without rules",
    async () => {
      const rows = parseReplayJsonl(readFileSync(FILE, "utf8"));
      const labels = LABELS_FILE.length === 0 ? {} : parseLabels(readFileSync(LABELS_FILE, "utf8"));
      const replayRows = resolveReplayRows(rows, labels);
      const ordered = timeOrder(replayRows);
      const positions = new Map(ordered.map((entry, index) => [entry.number, index] as const));
      const contributions = contributionsOf(replayRows);
      const outcomes: ReplayOutcome[] = [];
      setTeamRouters({ leader: () => Promise.resolve(null) });
      try {
        const rules = openHost(null);
        try {
          outcomes.push(...(await runBackend("rules", rules.host, replayRows, positions, contributions)));
        } finally {
          rules.db.close();
        }
        if (KEY.length > 0) {
          const jev = openHost(KEY);
          try {
            outcomes.push(...(await runBackend("jev", jev.host, replayRows, positions, contributions)));
          } finally {
            jev.db.close();
          }
        }
      } finally {
        setTeamRouters({ leader: null });
      }
      const report = buildReplayReport({ rows: replayRows, outcomes, includeText: INCLUDE_TEXT });
      process.stdout.write(`\n${report}\n`);
      expect(report).toContain(`rows: ${String(replayRows.length)}`);
    },
    1_800_000,
  );
});
