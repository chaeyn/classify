#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");

export const SEED_ACCOUNTS = ["seed-account-1", "seed-account-2", "seed-account-3"];
export const SEED_MODEL = "seed-model";
export const HUGE_BOT = "seed-bot-000";
export const MID_BOT = "seed-bot-001";
export const TEAM_ID = "5eed0000-0000-4000-8000-00000000a001";
export const KEPT_AFTER_SUMMARY = 400;

const DAY_MS = 86_400_000;
const END_MS = Date.UTC(2026, 0, 1);
const SPAN_MS = 180 * DAY_MS;

const WORDS = [
  "report", "table", "server", "window", "review", "budget", "ticket", "query", "index", "deploy",
  "meeting", "draft", "invoice", "notes", "branch", "release", "schedule", "summary", "folder", "client",
  "update", "status", "message", "worker", "device", "figure", "option", "change", "result", "answer",
];

export function defaultSeedPath() {
  return path.join(tmpdir(), "classify-bench-seed", "maru.db");
}

export function assertOutsideUserData(target) {
  const resolved = path.resolve(target);
  const userData = path.join(homedir(), ".maru");
  if (resolved === userData || resolved.startsWith(`${userData}${path.sep}`)) {
    throw new Error(`refusing to write under ${userData}`);
  }
  return resolved;
}

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function makeIds(random) {
  const hex = (length) => {
    let out = "";
    while (out.length < length) out += Math.floor(random() * 0x100000000).toString(16).padStart(8, "0");
    return out.slice(0, length);
  };
  return () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
}

function makeText(random) {
  return (chars) => {
    const parts = [];
    let length = 0;
    while (length < chars) {
      const word = WORDS[Math.floor(random() * WORDS.length)];
      parts.push(word);
      length += word.length + 1;
    }
    return parts.join(" ");
  };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function parseArgs(argv) {
  const options = { out: defaultSeedPath(), scale: 1, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--out") options.out = argv[(index += 1)] ?? "";
    else if (arg === "--scale") options.scale = Number(argv[(index += 1)]);
    else if (arg === "--force") options.force = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (options.out.length === 0) throw new Error("--out needs a path");
  if (!Number.isFinite(options.scale) || options.scale <= 0) throw new Error("--scale needs a positive number");
  return options;
}

export function seedPlan(scale) {
  const count = (value, least = 1) => Math.max(least, Math.round(value * scale));
  return {
    bots: 40,
    hugeTurns: count(25_000, 200),
    midBots: 9,
    midTurns: count(2_500, 50),
    smallTurns: count(500, 10),
    seatTurns: count(500, 10),
    teamPosts: count(500, 10),
    workers: count(3_000, 20),
    joinedRunningWorkers: 24,
    joinedDevices: 6,
    sshDevices: 4,
    clientDevices: 6,
    approvals: count(2_000, 10),
    reactions: count(5_000, 10),
    routines: 40,
    routineRuns: count(20_000, 40),
    wakes: count(1_000, 10),
    audit: count(50_000, 10),
    media: count(5_000, 10),
    evidence: count(20_000, 10),
    extraEvents: count(150_000, 10),
  };
}

export async function seedDatabase(options) {
  const out = assertOutsideUserData(options.out);
  if (existsSync(out)) {
    if (!options.force) throw new Error(`${out} exists. Pass --force to replace it`);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${out}${suffix}`, { force: true });
  }
  mkdirSync(path.dirname(out), { recursive: true });
  const built = path.join(serverDir, "dist/db/database.js");
  if (!existsSync(built)) throw new Error(`missing ${built}. Run: npm run build -w @chaeyn/classify-server`);
  const { openDatabase, migrate } = await import(pathToFileURL(built).href);

  const plan = seedPlan(options.scale);
  const random = prng(20260101);
  const uuid = makeIds(random);
  const words = makeText(random);
  const started = performance.now();

  const db = openDatabase(out);
  migrate(db);
  db.exec("PRAGMA synchronous = OFF");
  db.exec("PRAGMA cache_size = -200000");

  const insert = {
    account: db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES (?, 'anthropic', 'api-key', ?, 'ok', 'fresh')",
    ),
    model: db.prepare(
      "INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at) VALUES (?, ?, ?, '[]', ?, ?)",
    ),
    device: db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ),
    bot: db.prepare(
      "INSERT INTO bots (id, name, appearance, fallback_chain, permission_mode, allowlist, created_at) VALUES (?, ?, '{}', ?, 'full', '[]', ?)",
    ),
    conversation: db.prepare(
      `INSERT INTO conversations (id, bot_id, kind, title, context_summary, summarized_through_seq, read_through_seq, unread_count, created_at, team_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    member: db.prepare("INSERT INTO team_members (conversation_id, bot_id, role) VALUES (?, ?, ?)"),
    turn: db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, queued, answer, team)
       VALUES (?, ?, ?, 'done', ?, ?, ?, 0, ?, ?)`,
    ),
    message: db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    event: db.prepare("INSERT INTO events (type, ref, created_at) VALUES (?, ?, ?)"),
    worker: db.prepare(
      `INSERT INTO workers (id, bot_id, conversation_id, kind, engine, prompt, status, title, progress, seen, device_id, folder,
         tmux_target, capabilities, started_at, updated_at)
       VALUES (?, ?, ?, 'local-agent', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ),
    approval: db.prepare(
      `INSERT INTO approvals (id, bot_id, conversation_id, tool, summary, status, expires_at, decided_by, decided_at, kind, created_at)
       VALUES (?, ?, ?, 'shell', ?, ?, ?, 'user', ?, 'ask', ?)`,
    ),
    reaction: db.prepare("INSERT OR IGNORE INTO reactions (message_id, actor, emoji, created_at, id) VALUES (?, 'user', ?, ?, ?)"),
    routine: db.prepare(
      "INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)",
    ),
    routineRun: db.prepare(
      "INSERT INTO routine_runs (id, routine_id, status, started_at, ended_at, answer) VALUES (?, ?, 'done', ?, ?, ?)",
    ),
    wake: db.prepare(
      "INSERT INTO wakes (id, bot_id, conversation_id, kind, due_at, note, created_at, state) VALUES (?, ?, ?, 'follow-up', ?, ?, ?, 'fired')",
    ),
    audit: db.prepare("INSERT INTO audit (time, actor, action, target) VALUES (?, ?, ?, ?)"),
    media: db.prepare("INSERT INTO media (id, name, type, size, conversation_id, created_at) VALUES (?, ?, 'text/plain', ?, ?, ?)"),
    evidence: db.prepare(
      `INSERT INTO skill_evidence (id, turn_id, conversation_id, bot_id, kind, tool, detail, created_at)
       VALUES (?, ?, ?, ?, 'tool-failed', 'shell', ?, ?)`,
    ),
  };

  let pending = 0;
  db.exec("BEGIN");
  const step = () => {
    pending += 1;
    if (pending < 20_000) return;
    db.exec("COMMIT");
    db.exec("BEGIN");
    pending = 0;
  };

  const startMs = END_MS - SPAN_MS;
  for (const [index, id] of SEED_ACCOUNTS.entries()) {
    insert.account.run(id, `Seed account ${String(index + 1)}`);
    for (let model = 0; model < 12; model += 1) {
      insert.model.run(id, model === 0 ? SEED_MODEL : `seed-model-${String(model)}`, `Seed model ${String(model)}`, 200_000, iso(END_MS));
    }
  }

  const joined = [];
  for (let index = 0; index < plan.joinedDevices; index += 1) {
    const id = `seed-joined-${String(index)}`;
    joined.push(id);
    insert.device.run(id, `test-box-${String(index)}`, "joined", `seed-key-joined-${String(index)}`, null, iso(startMs), iso(END_MS));
  }
  for (let index = 0; index < plan.sshDevices; index += 1) {
    insert.device.run(`seed-ssh-${String(index)}`, `test-ssh-${String(index)}`, "ssh", null, `test-ssh-${String(index)}`, iso(startMs), null);
  }
  for (let index = 0; index < plan.clientDevices; index += 1) {
    insert.device.run(`seed-client-${String(index)}`, `Test client ${String(index)}`, "client", `seed-key-client-${String(index)}`, null, iso(startMs), iso(END_MS));
  }

  const bots = [];
  for (let index = 0; index < plan.bots; index += 1) {
    const id = `seed-bot-${String(index).padStart(3, "0")}`;
    const chain = JSON.stringify([{ account: SEED_ACCOUNTS[index % SEED_ACCOUNTS.length], model: SEED_MODEL }]);
    insert.bot.run(id, `Seed bot ${String(index)}`, chain, iso(startMs + index * 1000));
    bots.push({ id, main: uuid() });
  }

  const sampleMessages = [];
  const sampleTurns = [];
  const counts = { messages: 0, turns: 0, events: 0 };

  const fill = (conversationId, botId, turns, team) => {
    let seq = 0;
    const stride = SPAN_MS / (turns + 1);
    for (let index = 0; index < turns; index += 1) {
      const at = startMs + Math.floor(stride * (index + 1));
      const turnId = uuid();
      const account = SEED_ACCOUNTS[index % SEED_ACCOUNTS.length];
      const answer = words(300 + Math.floor(random() * 900));
      const attempts = JSON.stringify([{ account, accountLabel: "Seed account", model: SEED_MODEL, outcome: "answered", error: null }]);
      insert.turn.run(turnId, conversationId, "user", iso(at), iso(at + 9000), attempts, answer, team);
      insert.event.run("turn", turnId, iso(at));
      const userId = uuid();
      insert.message.run(userId, conversationId, (seq += 1), "user", null, words(60 + Math.floor(random() * 200)), "{}", turnId, iso(at));
      insert.event.run("message", userId, iso(at));
      const steps = index % 3 === 0 ? 0 : index % 3;
      for (let call = 0; call < steps; call += 1) {
        const data = JSON.stringify({
          tool: "shell",
          status: "done",
          summary: words(40),
          narration: null,
          callId: `call-${String(index)}-${String(call)}`,
          arguments: JSON.stringify({ command: words(30) }),
          batch: `batch-${String(index)}`,
          result: words(400 + Math.floor(random() * 800)),
        });
        insert.message.run(uuid(), conversationId, (seq += 1), "step", botId, words(40), data, turnId, iso(at + 2000 + call * 1000));
      }
      const answerId = uuid();
      const attachments =
        index % 25 === 0
          ? [{ media: `seedmedia${String(counts.turns)}`, name: `seed-${String(index)}.md`, type: "text/markdown", size: 1200 + (index % 900) }]
          : undefined;
      const data = JSON.stringify({ model: { account, model: SEED_MODEL }, attachments });
      insert.message.run(answerId, conversationId, (seq += 1), "assistant", botId, answer, data, turnId, iso(at + 9000));
      insert.event.run("message", answerId, iso(at + 9000));
      insert.event.run("conversation", conversationId, iso(at + 9000));
      insert.event.run("turn", turnId, iso(at + 9000));
      counts.messages += 2 + steps;
      counts.turns += 1;
      counts.events += 5;
      if (index % 97 === 0) {
        sampleMessages.push({ id: answerId, conversationId, botId });
        sampleTurns.push({ id: turnId, conversationId, botId });
      }
      step();
    }
    return seq;
  };

  for (const [index, bot] of bots.entries()) {
    const turns = index === 0 ? plan.hugeTurns : index <= plan.midBots ? plan.midTurns : plan.smallTurns;
    insert.conversation.run(bot.main, bot.id, "main", null, null, null, 0, 0, iso(startMs + index * 1000), null);
    const lastSeq = fill(bot.main, bot.id, turns, null);
    const through = lastSeq > KEPT_AFTER_SUMMARY * 2 ? lastSeq - KEPT_AFTER_SUMMARY : null;
    db.prepare(
      "UPDATE conversations SET read_through_seq = ?, context_summary = ?, summarized_through_seq = ? WHERE id = ?",
    ).run(lastSeq, through === null ? null : words(4000), through, bot.main);
  }

  const teamBots = bots.slice(2, 6);
  const leader = teamBots[0];
  if (leader === undefined) throw new Error("no team leader");
  insert.conversation.run(TEAM_ID, leader.id, "team", "Seed team", null, null, 0, 0, iso(startMs), null);
  for (const [index, bot] of teamBots.entries()) insert.member.run(TEAM_ID, bot.id, index === 0 ? "leader" : "member");
  let teamSeq = 0;
  const posts = [];
  for (let index = 0; index < plan.teamPosts; index += 1) {
    const id = uuid();
    posts.push(id);
    const at = startMs + Math.floor((SPAN_MS / (plan.teamPosts + 1)) * (index + 1));
    insert.message.run(id, TEAM_ID, (teamSeq += 1), "user", null, words(120), JSON.stringify({ teamPost: true }), null, iso(at));
    insert.event.run("message", id, iso(at));
    counts.messages += 1;
    counts.events += 1;
    step();
  }
  for (const bot of teamBots) {
    const seat = uuid();
    insert.conversation.run(seat, bot.id, "seat", null, null, null, 0, 0, iso(startMs), TEAM_ID);
    const post = posts[0];
    if (post === undefined) throw new Error("no team post");
    const lastSeq = fill(seat, bot.id, plan.seatTurns, JSON.stringify({ conversation: TEAM_ID, post }));
    db.prepare("UPDATE conversations SET read_through_seq = ? WHERE id = ?").run(lastSeq, seat);
  }
  db.prepare("UPDATE conversations SET read_through_seq = ? WHERE id = ?").run(teamSeq, TEAM_ID);

  const statuses = ["done", "done", "done", "failed", "cancelled"];
  for (let index = 0; index < plan.workers; index += 1) {
    const bot = bots[index % bots.length];
    if (bot === undefined) throw new Error("no bot");
    const at = startMs + Math.floor(random() * SPAN_MS);
    insert.worker.run(
      uuid(), bot.id, bot.main, "claude", words(200), statuses[index % statuses.length], words(30), words(80),
      index % 2 === 0 ? joined[index % joined.length] : null, "/tmp/seed-folder", null, "[]", iso(at), iso(at + 600_000),
    );
    step();
  }
  for (let index = 0; index < plan.joinedRunningWorkers; index += 1) {
    const bot = bots[index % bots.length];
    if (bot === undefined) throw new Error("no bot");
    const tmux = `maru-seed:20260101-0000-seed-${String(index).padStart(3, "0")}`;
    insert.worker.run(
      uuid(), bot.id, bot.main, "claude", words(200), "running", words(30), words(80),
      joined[index % joined.length], "/tmp/seed-folder", tmux, JSON.stringify(["terminal", "stop", "steer"]),
      iso(END_MS - 3_600_000), iso(END_MS - 60_000),
    );
  }

  const pick = (list) => {
    const item = list[Math.floor(random() * list.length)];
    if (item === undefined) throw new Error("empty sample");
    return item;
  };
  for (let index = 0; index < plan.approvals; index += 1) {
    const turn = pick(sampleTurns);
    const at = startMs + Math.floor(random() * SPAN_MS);
    insert.approval.run(uuid(), turn.botId, turn.conversationId, words(60), index % 4 === 0 ? "deny" : "allow-once", iso(at + 600_000), iso(at + 5000), iso(at));
    step();
  }
  for (let index = 0; index < plan.reactions; index += 1) {
    const message = pick(sampleMessages);
    insert.reaction.run(message.id, index % 2 === 0 ? "+1" : "eyes", iso(startMs + Math.floor(random() * SPAN_MS)), uuid());
    step();
  }
  const routines = [];
  for (let index = 0; index < plan.routines; index += 1) {
    const bot = bots[index % bots.length];
    if (bot === undefined) throw new Error("no bot");
    const id = `seed-routine-${String(index)}`;
    routines.push(id);
    insert.routine.run(id, bot.id, `Seed routine ${String(index)}`, words(200), JSON.stringify({ kind: "every", minutes: 1440 }), iso(startMs));
  }
  for (let index = 0; index < plan.routineRuns; index += 1) {
    const at = startMs + Math.floor(random() * SPAN_MS);
    insert.routineRun.run(uuid(), pick(routines), iso(at), iso(at + 30_000), words(300));
    step();
  }
  for (let index = 0; index < plan.wakes; index += 1) {
    const turn = pick(sampleTurns);
    const at = startMs + Math.floor(random() * SPAN_MS);
    insert.wake.run(uuid(), turn.botId, turn.conversationId, iso(at + 600_000), words(80), iso(at));
    step();
  }
  for (let index = 0; index < plan.audit; index += 1) {
    insert.audit.run(iso(startMs + Math.floor(random() * SPAN_MS)), "user", "tool.run", words(40));
    step();
  }
  for (let index = 0; index < plan.media; index += 1) {
    const turn = pick(sampleTurns);
    insert.media.run(uuid(), `seed-${String(index)}.txt`, 100 + index, turn.conversationId, iso(startMs + Math.floor(random() * SPAN_MS)));
    step();
  }
  for (let index = 0; index < plan.evidence; index += 1) {
    const turn = pick(sampleTurns);
    insert.evidence.run(uuid(), turn.id, turn.conversationId, turn.botId, words(120), iso(startMs + Math.floor(random() * SPAN_MS)));
    step();
  }
  const kinds = ["worker", "account", "read", "settings", "device"];
  for (let index = 0; index < plan.extraEvents; index += 1) {
    const kind = kinds[index % kinds.length];
    const ref = kind === "account" ? pick(SEED_ACCOUNTS) : kind === "read" ? pick(bots).main : `seed-ref-${String(index % 500)}`;
    insert.event.run(kind, ref, iso(startMs + Math.floor((SPAN_MS / plan.extraEvents) * index)));
    counts.events += 1;
    step();
  }

  db.exec("COMMIT");
  db.exec("PRAGMA synchronous = FULL");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();

  return {
    path: out,
    bytes: statSync(out).size,
    ms: performance.now() - started,
    bots: plan.bots,
    hugeConversation: bots[0]?.main ?? "",
    midConversation: bots[1]?.main ?? "",
    ...counts,
    workers: plan.workers + plan.joinedRunningWorkers,
  };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await seedDatabase(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify({ ...result, ms: Math.round(result.ms), megabytes: Math.round(result.bytes / 1048576) })}\n`);
  } catch (error) {
    process.stderr.write(`seed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
