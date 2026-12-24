import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import {
  clipHeadTail,
  recentTeamLines,
  TEAM_ROUTING_THREAD_LIMIT,
  TEAM_ROUTING_THREAD_LINE_LIMIT,
  TEAM_THREAD_LINE_LIMIT,
  TEAM_THREAD_LIMIT,
} from "./teams.js";

const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

interface ThreadWorld {
  readonly db: DatabaseSync;
  readonly team: string;
  readonly seats: { readonly lead: string; readonly ada: string; readonly scout: string };
  readonly seqs: Map<string, number>;
  clock: number;
}

function threadWorld(): ThreadWorld {
  const db = openDatabase(":memory:");
  migrate(db);
  dbs.push(db);
  const createdAt = "2026-12-20T00:00:00.000Z";
  for (const [id, name] of [["lead", "Lead"], ["ada", "Ada"], ["scout", "Scout"]] as const) {
    db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run(id, name, createdAt);
  }
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('team-1', 'lead', 'team', ?)").run(createdAt);
  for (const bot of ["lead", "ada", "scout"]) {
    db.prepare("INSERT INTO conversations (id, bot_id, kind, team_id, created_at) VALUES (?, ?, 'seat', 'team-1', ?)").run(
      `seat-${bot}`,
      bot,
      createdAt,
    );
  }
  return {
    db,
    team: "team-1",
    seats: { lead: "seat-lead", ada: "seat-ada", scout: "seat-scout" },
    seqs: new Map(),
    clock: Date.parse(createdAt),
  };
}

function nextSeq(world: ThreadWorld, conversationId: string): number {
  const seq = (world.seqs.get(conversationId) ?? 0) + 1;
  world.seqs.set(conversationId, seq);
  return seq;
}

function message(
  world: ThreadWorld,
  input: {
    readonly id: string;
    readonly conversation: string;
    readonly kind: "user" | "assistant" | "progress" | "step" | "event";
    readonly bot?: string;
    readonly text: string;
    readonly data?: unknown;
    readonly turn?: string;
  },
): void {
  world.clock += 1000;
  world.db
    .prepare(
      `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.conversation,
      nextSeq(world, input.conversation),
      input.kind,
      input.bot ?? null,
      input.text,
      JSON.stringify(input.data ?? {}),
      input.turn ?? null,
      new Date(world.clock).toISOString(),
    );
}

function turn(
  world: ThreadWorld,
  input: {
    readonly id: string;
    readonly conversation: string;
    readonly role?: string;
    readonly planStep?: string;
  },
): void {
  const team =
    input.role === undefined
      ? null
      : JSON.stringify({ conversation: world.team, post: "p", ...(input.role === "" ? {} : { role: input.role }) });
  world.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, team, plan_step)
       VALUES (?, ?, 'user', 'done', ?, ?, ?)`,
    )
    .run(input.id, input.conversation, new Date(world.clock).toISOString(), team, input.planStep ?? null);
}

describe("clipHeadTail", () => {
  it("keeps the first 60 percent and the last 40 percent of an overlong line", () => {
    const raw = `HEAD-${"a".repeat(400)}-TAIL`;
    expect(clipHeadTail("short", 10)).toBe("short");
    expect(clipHeadTail(raw, 100)).toBe(`${raw.slice(0, 60)}…${raw.slice(-39)}`);
    expect(clipHeadTail(raw, 100)).toHaveLength(100);
    expect(clipHeadTail(raw, 300)).toBe(`${raw.slice(0, 180)}…${raw.slice(-119)}`);
    expect(clipHeadTail(raw, 1)).toBe("…");
    expect(clipHeadTail(raw, 0)).toBe("");
  });

  it("keeps the head and tail when a routing line exceeds its limit", () => {
    const world = threadWorld();
    const raw = `HEADMARK-${"m".repeat(700)}-TAILMARK`;
    message(world, { id: "long", conversation: world.team, kind: "user", text: raw });

    const routing = recentTeamLines(world.db, world.team, {
      routing: true,
      limit: TEAM_ROUTING_THREAD_LIMIT,
      lineLimit: TEAM_ROUTING_THREAD_LINE_LIMIT,
    });
    expect(routing).toHaveLength(1);
    expect(routing[0]?.text).toHaveLength(TEAM_ROUTING_THREAD_LINE_LIMIT);
    expect(routing[0]?.text.startsWith(raw.slice(0, Math.floor(TEAM_ROUTING_THREAD_LINE_LIMIT * 0.6)))).toBe(true);
    expect(routing[0]?.text.endsWith(raw.slice(-(TEAM_ROUTING_THREAD_LINE_LIMIT - Math.floor(TEAM_ROUTING_THREAD_LINE_LIMIT * 0.6) - 1)))).toBe(true);
    expect(routing[0]?.text).toContain("…");
    expect(routing[0]?.text).toContain("HEADMARK-");
    expect(routing[0]?.text).toContain("-TAILMARK");
  });
});

describe("recentTeamLines", () => {
  it("keeps the answering thread unchanged and widens the routing thread to progress and choice rows", () => {
    const world = threadWorld();
    turn(world, { id: "t-work", conversation: world.seats.ada, role: "work" });
    turn(world, { id: "t-answer", conversation: world.seats.ada, role: "answer" });
    turn(world, { id: "t-plan", conversation: world.seats.ada, role: "answer", planStep: "s0" });

    message(world, { id: "u1", conversation: world.team, kind: "user", text: "person asks" });
    message(world, { id: "a1", conversation: world.team, kind: "assistant", bot: "lead", text: "Lead final reply" });
    message(world, { id: "g1", conversation: world.team, kind: "progress", bot: "lead", text: "Progress note: A. Lead, B. Scout" });
    message(world, { id: "g2", conversation: world.team, kind: "progress", bot: "lead", text: "Lead visible message", data: { send: true } });
    message(world, { id: "sp1", conversation: world.seats.ada, kind: "progress", bot: "ada", text: "Ada visible message", data: { send: true } });
    message(world, { id: "sp0", conversation: world.seats.ada, kind: "progress", bot: "ada", text: "Ada hidden status" });
    message(world, {
      id: "c1",
      conversation: world.seats.ada,
      kind: "assistant",
      bot: "ada",
      text: "Which one?\n\nA. Lead\nB. Scout",
      data: { post: "reply", choice: { question: "Which one?", options: [{ key: "A", label: "Lead" }, { key: "B", label: "Scout" }] } },
      turn: "t-work",
    });
    message(world, { id: "a2", conversation: world.seats.ada, kind: "assistant", bot: "ada", text: "Ada answer row", turn: "t-answer" });
    message(world, { id: "w1", conversation: world.seats.ada, kind: "assistant", bot: "ada", text: "Worker answer row", turn: "t-work" });
    message(world, {
      id: "ps1",
      conversation: world.seats.ada,
      kind: "assistant",
      bot: "ada",
      text: "Plan step choice",
      data: { choice: { question: "Step?", options: [{ key: "A", label: "Yes" }, { key: "B", label: "No" }] } },
      turn: "t-plan",
    });
    message(world, { id: "ps2", conversation: world.team, kind: "assistant", bot: "lead", text: "Marked plan step", data: { planStep: "s1" } });
    message(world, { id: "st1", conversation: world.team, kind: "step", bot: "lead", text: "Step row" });
    message(world, { id: "ev1", conversation: world.team, kind: "event", bot: "lead", text: "Event row" });

    const answering = recentTeamLines(world.db, world.team);
    expect(answering.map((line) => `${line.author}: ${line.text}`)).toEqual([
      "person: person asks",
      "Lead: Lead final reply",
      "Ada: Ada answer row",
      "Ada: Plan step choice",
    ]);
    expect(answering.every((line) => line.kind === undefined)).toBe(true);

    const routing = recentTeamLines(world.db, world.team, { routing: true });
    expect(routing.map((line) => [line.author, line.kind, line.text])).toEqual([
      ["person", undefined, "person asks"],
      ["Lead", undefined, "Lead final reply"],
      ["Lead", "progress", "Progress note: A. Lead, B. Scout"],
      ["Lead", "progress", "Lead visible message"],
      ["Ada", "progress", "Ada visible message"],
      ["Ada", "choice", "Which one?\n\nA. Lead\nB. Scout"],
      ["Ada", undefined, "Ada answer row"],
    ]);
  });

  it("bounds the routing thread to 18 lines and the answering thread to 12 in order", () => {
    const world = threadWorld();
    for (let index = 1; index <= 24; index += 1) {
      message(world, {
        id: `m${String(index)}`,
        conversation: world.team,
        kind: "user",
        text: `message-${String(index).padStart(2, "0")}`,
      });
    }

    const answering = recentTeamLines(world.db, world.team);
    expect(answering).toHaveLength(TEAM_THREAD_LIMIT);
    expect(answering.map((line) => line.text)).toEqual(
      Array.from({ length: TEAM_THREAD_LIMIT }, (_, index) => `message-${String(index + 13).padStart(2, "0")}`),
    );

    const routing = recentTeamLines(world.db, world.team, {
      routing: true,
      limit: TEAM_ROUTING_THREAD_LIMIT,
      lineLimit: TEAM_ROUTING_THREAD_LINE_LIMIT,
    });
    expect(routing).toHaveLength(TEAM_ROUTING_THREAD_LIMIT);
    expect(routing.map((line) => line.text)).toEqual(
      Array.from({ length: TEAM_ROUTING_THREAD_LIMIT }, (_, index) => `message-${String(index + 7).padStart(2, "0")}`),
    );
  });

  it("keeps the answering thread at 300 characters per line by default", () => {
    const world = threadWorld();
    const raw = `HEAD-${"b".repeat(500)}-TAIL`;
    message(world, { id: "long", conversation: world.team, kind: "user", text: raw });
    const answering = recentTeamLines(world.db, world.team);
    expect(answering[0]?.text).toHaveLength(TEAM_THREAD_LINE_LIMIT);
    expect(answering[0]?.text).toBe(`${raw.slice(0, 180)}…${raw.slice(-119)}`);
  });
});
