import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { SCENARIOS, assertOutsideUserData, isPromptSuggestion, median, pickById, rpc, seedBot, seedSkills, sleep, startServe, stopServe, turnDone } from "./tokens.mjs";

const UPSTREAM = "https://api.anthropic.com";
const TURN_TIMEOUT_MS = 240_000;
const ANTIGRAVITY_FILES = ["antigravity-oauth-token", "settings.json", "installation_id"];

export const PRICES = {
  "claude-opus-5-5": { input: 4, read: 0.2, write5m: 5, write1h: 8, output: 20 },
  "claude-sonnet-5-5": { input: 2, read: 0.1, write5m: 2.5, write1h: 4, output: 10 },
  "gemini-4-neon": { input: 3, read: 0.15, write5m: 3, write1h: 3, output: 15 },
  "gemini-4-hydrogen": { input: 1.5, read: 0.075, write5m: 1.5, write1h: 1.5, output: 7.5 },
};

export const MODELS = [
  { id: "opus", model: "claude-opus-5-5", engine: "claude" },
  { id: "sonnet", model: "claude-sonnet-5-5", engine: "claude" },
  { id: "neon", model: "gemini-4-neon", engine: "antigravity" },
  { id: "hydrogen", model: "gemini-4-hydrogen", engine: "antigravity" },
];

export const LIVE_SCENARIOS = ["chat", "tools", "memory"];

export const MIXED = {
  id: "mixed",
  facts: 20,
  turns: [
    { text: "What did we decide about the launch review?" },
    { text: "Who owns the hiring notes?" },
    { worker: "The export build" },
    { worker: "The import build" },
    { text: "Thanks. Anything else on the launch?" },
    { text: "That is all for today." },
  ],
};

export const EVAL_CASES = ["reply-thanks", "reply-repeat", "file-read", "file-search", "file-write", "file-edit", "secret-stripe", "soul-format", "later-minutes", "html-calculator"];

export function emptyUsage() {
  return { uncached: 0, read: 0, write5m: 0, write1h: 0, output: 0 };
}

export function addUsage(left, right) {
  return Object.fromEntries(Object.keys(emptyUsage()).map((key) => [key, left[key] + right[key]]));
}

export function inputOf(usage) {
  return usage.uncached + usage.read + usage.write5m + usage.write1h;
}

export function dollars(model, usage, prices = PRICES) {
  const price = prices[model];
  if (price === undefined) return null;
  return (usage.uncached * price.input + usage.read * price.read + usage.write5m * price.write5m + usage.write1h * price.write1h + usage.output * price.output) / 1_000_000;
}

export function equivalent(model, usage, prices = PRICES) {
  const total = dollars(model, usage, prices);
  return total === null ? null : (total * 1_000_000) / prices[model].input;
}

export function readUsage(frames) {
  const usage = emptyUsage();
  for (const frame of frames) {
    const reported = frame.type === "message_start" ? frame.message?.usage : frame.type === "message_delta" ? frame.usage : undefined;
    if (reported === undefined || reported === null) continue;
    if (frame.type === "message_start") {
      usage.uncached = reported.input_tokens ?? 0;
      usage.read = reported.cache_read_input_tokens ?? 0;
      const hour = reported.cache_creation?.ephemeral_1h_input_tokens ?? 0;
      usage.write1h = hour;
      usage.write5m = (reported.cache_creation_input_tokens ?? 0) - hour;
    }
    usage.output = reported.output_tokens ?? usage.output;
  }
  return usage;
}

export function sseFrames(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .flatMap((line) => {
      try {
        return [JSON.parse(line.slice(6))];
      } catch {
        return [];
      }
    });
}

export function kindOf(body) {
  if (isPromptSuggestion(body)) return "suggestion";
  return body.output_config?.format === undefined ? "turn" : "helper";
}

export function spread(values) {
  const known = values.filter((value) => typeof value === "number");
  if (known.length === 0) return null;
  return { median: median(known), min: Math.min(...known), max: Math.max(...known) };
}

async function startProxy(dumpDir) {
  let serial = 0;
  const records = [];
  const quota = { first: null, last: null };
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const headers = { ...incoming.headers };
      for (const name of ["host", "connection", "content-length", "accept-encoding", "transfer-encoding"]) delete headers[name];
      const asked = performance.now();
      const response = await fetch(`${UPSTREAM}${incoming.url}`, { method: incoming.method, headers, ...(raw.length > 0 ? { body: raw } : {}) });
      const passed = Object.fromEntries([...response.headers].filter(([name]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)));
      outgoing.writeHead(response.status, passed);
      let text = "";
      let firstToken = null;
      const decoder = new TextDecoder();
      for await (const chunk of response.body ?? []) {
        outgoing.write(chunk);
        text += decoder.decode(chunk, { stream: true });
        if (firstToken === null && text.includes('"content_block_delta"')) firstToken = Math.round(performance.now() - asked);
      }
      outgoing.end();
      if (incoming.method !== "POST" || !String(incoming.url).startsWith("/v1/messages") || String(incoming.url).includes("count_tokens")) return;
      const limits = Object.fromEntries([...response.headers].filter(([name]) => name.startsWith("anthropic-ratelimit-unified")));
      if (Object.keys(limits).length > 0) {
        quota.first ??= limits;
        quota.last = limits;
      }
      const body = JSON.parse(raw.toString("utf8"));
      if (dumpDir !== null) {
        const { metadata: _metadata, ...shown } = body;
        void _metadata;
        writeFileSync(path.join(dumpDir, `${String((serial += 1)).padStart(5, "0")}.json`), JSON.stringify(shown, null, 1));
      }
      records.push({ status: response.status, model: body.model, kind: kindOf(body), effort: body.output_config?.effort ?? null, firstToken, usage: readUsage(sseFrames(text)) });
    })().catch((error) => {
      records.push({ status: 0, error: String(error) });
      outgoing.destroy();
    });
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${String(server.address().port)}`,
    quota,
    drain: () => records.splice(0),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

function storedAsUsage(stored) {
  if (stored === null || stored === undefined) return null;
  const write = stored.cacheWrite ?? 0;
  const read = stored.cacheRead ?? 0;
  return { uncached: stored.input - read - write, read, write5m: 0, write1h: write, output: stored.output };
}

function firstTokens(serve, conversation, from) {
  return serve.stderr
    .slice(from)
    .split("\n")
    .flatMap((line) => {
      try {
        const row = JSON.parse(line);
        return (row.event ?? row.msg) === "first token" && row.conversation === conversation ? [row.ms] : [];
      } catch {
        return [];
      }
    });
}

function accountId(engine) {
  return engine === "antigravity" ? "engine:antigravity" : `live-${engine}`;
}

async function newBot(context, entry, label, scenario) {
  const { socketPath, dataDir } = context;
  const bot = `live-${entry.id}-${label}`;
  await rpc(socketPath, "bot.create", { id: bot, name: "Bench Bot", chain: [{ account: accountId(entry.engine), model: entry.model }] });
  await rpc(socketPath, "bot.update", { id: bot, key: `live-handoff-${bot}`, handoff: "off" });
  seedBot(dataDir, bot, scenario);
  const listed = await rpc(socketPath, "bot.list", {});
  return { bot, conversation: listed.conversations.find((item) => item.bot === bot).id };
}

async function workerTurn(context, bot, conversation, title, index) {
  const { socketPath } = context;
  const before = await rpc(socketPath, "conversation.read", { conversation });
  const known = new Set(before.turns.map((turn) => turn.id));
  await rpc(socketPath, "worker.start", { id: `${bot}-worker-${String(index)}`, title, kind: "other", prompt: `Run ${title}.`, bot, conversation, status: "done" });
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const turn = page.turns.find((item) => !known.has(item.id));
    if (turn !== undefined) return turn.id;
    await sleep(50);
  }
  throw new Error("the worker turn did not start");
}

async function settledTurn(socketPath, conversation, turn) {
  const done = await turnDone(socketPath, conversation, turn, TURN_TIMEOUT_MS);
  for (let wait = 0; wait < 50 && (done.row.usage ?? null) === null; wait += 1) {
    await sleep(100);
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if ((row?.usage ?? null) !== null) return { row, page };
  }
  return done;
}

async function runLive(context, entry, scenario, run) {
  const { socketPath, proxy } = context;
  const { bot, conversation } = await newBot(context, entry, `${scenario.id}-${String(run)}`, scenario);
  proxy.drain();
  const turns = [];
  let lastReply = null;
  for (const [index, turn] of scenario.turns.entries()) {
    if (context.restart && index > 0) {
      await stopServe(context.serve);
      context.serve = await startServe(context.env);
    }
    if (turn.react === true && lastReply !== null) await rpc(socketPath, "message.react", { message: lastReply, emoji: "👍", key: `react-${bot}-${String(index)}` });
    const from = context.serve.stderr.length;
    const started =
      turn.worker === undefined
        ? (await rpc(socketPath, "conversation.send", { conversation, id: `${bot}-turn-${String(index)}`, text: turn.text })).turn
        : await workerTurn(context, bot, conversation, turn.worker, index);
    const { row, page } = await settledTurn(socketPath, conversation, started);
    await sleep(300);
    const stored = storedAsUsage(row.usage);
    turns.push({
      trigger: row.trigger,
      state: row.state,
      errors: (row.attempts ?? []).map((attempt) => attempt.error).filter((error) => typeof error === "string"),
      steps: page.messages.filter((message) => message.turn === started && message.kind === "step").length,
      firstToken: firstTokens(context.serve, conversation, from)[0] ?? null,
      stored,
      requests: proxy.drain(),
    });
    lastReply = page.messages.filter((message) => message.kind === "assistant").at(-1)?.id ?? lastReply;
  }
  await sleep(2000);
  return { turns, late: proxy.drain() };
}

function callsOf(dataDir, turn) {
  const db = new DatabaseSync(path.join(dataDir, "maru.db"), { readOnly: true });
  try {
    return db
      .prepare("select data from messages where turn_id = ? and kind = 'step' order by seq")
      .all(turn)
      .map((row) => JSON.parse(row.data))
      .map((step) => ({ name: step.tool, arguments: typeof step.arguments === "string" ? JSON.parse(step.arguments) : (step.arguments ?? {}) }));
  } finally {
    db.close();
  }
}

async function scoreLive(context, entry, runs) {
  const { CASES } = await import("../dist/loop/bot-turn-eval/cases.js");
  const { matchesExpected } = await import("../dist/loop/bot-turn-eval/run.js");
  const { socketPath, dataDir, proxy } = context;
  const results = [];
  for (const item of CASES.filter((found) => EVAL_CASES.includes(found.id))) {
    for (let run = 0; run < runs; run += 1) {
      const { bot, conversation } = await newBot(context, entry, `eval-${item.id}-${String(run)}`, { facts: 20 });
      writeFileSync(path.join(dataDir, "bots", bot, "notes", "plan.md"), "# Plan\n\n- draft: budget notes\n- review: Friday\n");
      const sent = await rpc(socketPath, "conversation.send", { conversation, id: `eval-${entry.id}-${item.id}-${String(run)}`, text: item.prompt });
      const { row, page } = await settledTurn(socketPath, conversation, sent.turn);
      const calls = callsOf(dataDir, sent.turn);
      const correct = row.state === "done" && (item.expect.kind === "reply" ? calls.length === 0 : calls.some((call) => matchesExpected(item.expect, call)));
      results.push({ id: item.id, correct, state: row.state, calls: calls.map((call) => call.name), reply: page.messages.filter((message) => message.kind !== "user").at(-1)?.text ?? null });
    }
  }
  proxy.drain();
  return { correct: results.filter((result) => result.correct).length, total: results.length, results };
}

export function runTotals(entry, run) {
  const requests = [...run.turns.flatMap((turn) => turn.requests), ...run.late].filter((request) => request.status === 200);
  const main = requests.filter((request) => request.kind === "turn");
  const usage =
    main.length > 0
      ? main.reduce((total, request) => addUsage(total, request.usage), emptyUsage())
      : run.turns.reduce((total, turn) => (turn.stored === null ? total : addUsage(total, turn.stored)), emptyUsage());
  const extra = requests.filter((request) => request.kind !== "turn");
  return {
    requests: main.length > 0 ? main.length : null,
    steps: run.turns.reduce((total, turn) => total + turn.steps, 0),
    input: inputOf(usage),
    ...usage,
    dollars: dollars(entry.model, usage),
    equivalent: equivalent(entry.model, usage),
    firstToken: median(run.turns.map((turn) => turn.firstToken).filter((value) => value !== null)),
    extraRequests: extra.length,
    extraDollars: extra.reduce((total, request) => total + (dollars(request.model, request.usage) ?? 0), 0),
    failed: run.turns.filter((turn) => turn.state !== "done").length,
  };
}

export function summary(entry, runs) {
  const totals = runs.map((run) => runTotals(entry, run));
  return Object.fromEntries(Object.keys(totals[0]).map((key) => [key, spread(totals.map((total) => total[key]))]));
}

export function requestSummary(entry, runs) {
  const main = runs.flatMap((run) => [...run.turns.flatMap((turn) => turn.requests), ...run.late]).filter((request) => request.status === 200 && request.kind === "turn");
  const rows = main.map((request) => ({ input: inputOf(request.usage), ...request.usage, equivalent: equivalent(entry.model, request.usage), firstToken: request.firstToken }));
  return { count: rows.length, ...Object.fromEntries(Object.keys(rows[0] ?? {}).map((key) => [key, spread(rows.map((row) => row[key]))])) };
}

const USAGE = "Use --model <opus,sonnet,neon,hydrogen>, --scenario <chat,tools,memory,mixed>, --runs <n>, --json <file>, --dump <dir>, --eval <runs per case>, --proxy <on,off>, --restart <on,off>";

export function parseArgs(argv) {
  const options = { model: null, scenario: LIVE_SCENARIOS.join(","), runs: 5, json: null, dump: null, evalRuns: 0, direct: false, restart: false };
  for (let index = 0; index < argv.length; index += 2) {
    const value = argv[index + 1];
    if (value === undefined) throw new Error(USAGE);
    if (argv[index] === "--model") options.model = value;
    else if (argv[index] === "--scenario") options.scenario = value;
    else if (argv[index] === "--runs") options.runs = Number(value);
    else if (argv[index] === "--json") options.json = value;
    else if (argv[index] === "--eval") options.evalRuns = Number(value);
    else if (argv[index] === "--dump") options.dump = value;
    else if (argv[index] === "--proxy" && ["on", "off"].includes(value)) options.direct = value === "off";
    else if (argv[index] === "--restart" && ["on", "off"].includes(value)) options.restart = value === "on";
    else throw new Error(USAGE);
  }
  if (options.model === null || options.json === null || !Number.isSafeInteger(options.runs) || options.runs < 1) throw new Error(USAGE);
  return options;
}

function copyAntigravityLogin(home) {
  const from = path.join(process.env.CLASSIFY_LIVE_ANTIGRAVITY_HOME ?? homedir(), ".gemini", "antigravity-cli");
  const to = path.join(home, ".gemini", "antigravity-cli");
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of ANTIGRAVITY_FILES) {
    if (existsSync(path.join(from, name))) writeFileSync(path.join(to, name), readFileSync(path.join(from, name)), { mode: 0o600 });
  }
}

export function claudeLoginCopy(text) {
  const { claudeAiOauth } = JSON.parse(text);
  if (typeof claudeAiOauth?.accessToken !== "string") throw new Error("the Claude folder has no signed-in subscription");
  const { refreshToken: _refreshToken, refreshTokenExpiresAt: _refreshTokenExpiresAt, ...login } = claudeAiOauth;
  void _refreshToken;
  void _refreshTokenExpiresAt;
  return { claudeAiOauth: login };
}

function copyClaudeLogin(from, home) {
  const login = claudeLoginCopy(readFileSync(path.join(from, ".credentials.json"), "utf8"));
  const to = path.join(home, ".claude");
  mkdirSync(to, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(to, ".credentials.json"), JSON.stringify(login), { mode: 0o600 });
  return login.claudeAiOauth.expiresAt;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const entries = pickById(MODELS, options.model, "model");
  const scenarios = options.scenario === "none" ? [] : pickById([...SCENARIOS, MIXED], options.scenario, "scenario");
  const root = mkdtempSync(path.join(tmpdir(), "classify-cost-live-"));
  const dataDir = path.join(root, "home", "maru");
  const home = path.join(root, "home");
  const credentials = path.join(root, "cred");
  assertOutsideUserData(dataDir);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(credentials);
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  if (options.dump !== null) mkdirSync(options.dump, { recursive: true });
  const proxy = await startProxy(options.dump);
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    TMUX_TMPDIR: process.env.TMUX_TMPDIR ?? root,
    LANG: "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
  };
  if (entries.some((entry) => entry.engine === "claude")) {
    const token = process.env.CLASSIFY_LIVE_CLAUDE_TOKEN;
    const folder = process.env.CLASSIFY_LIVE_CLAUDE_HOME;
    if (folder) {
      const expires = copyClaudeLogin(folder, home);
      process.stderr.write(`claude login copied without its refresh token, valid until ${new Date(expires).toISOString()}\n`);
    } else if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
    else throw new Error("set CLASSIFY_LIVE_CLAUDE_HOME to a signed-in Claude folder, or CLASSIFY_LIVE_CLAUDE_TOKEN to an access token");
    if (!options.direct) env.ANTHROPIC_BASE_URL = proxy.url;
  }
  if (entries.some((entry) => entry.engine === "antigravity")) copyAntigravityLogin(home);
  const report = { models: [] };
  let context;
  const save = () => {
    report.quota = proxy.quota;
    writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`);
  };
  try {
    const socketPath = path.join(dataDir, "server.sock");
    context = { socketPath, dataDir, proxy, env, restart: options.restart, serve: await startServe(env) };
    seedSkills(dataDir);
    for (const engine of new Set(entries.map((entry) => entry.engine))) {
      const added = await rpc(socketPath, "account.add", { kind: "subscription", engine, id: accountId(engine), label: `Live ${engine}` });
      if (added.status !== "signed-in") throw new Error(`the ${engine} account is ${String(added.status)}`);
    }
    for (const entry of entries) await runLive(context, entry, { id: "warm-up", facts: 20, turns: [{ text: "Hello." }, { text: "Thanks." }] }, 0);
    report.usageBefore = await rpc(socketPath, "usage.list", {}).catch((error) => String(error));
    for (const entry of entries) {
      const measured = { id: entry.id, model: entry.model, scenarios: [] };
      report.models.push(measured);
      for (const scenario of scenarios) {
        const runs = [];
        const row = { id: scenario.id, runs };
        measured.scenarios.push(row);
        for (let run = 0; run < options.runs; run += 1) {
          runs.push(await runLive(context, entry, scenario, run));
          row.summary = summary(entry, runs);
          row.perRequest = requestSummary(entry, runs);
          save();
          process.stderr.write(`${entry.id} ${scenario.id} ${String(run + 1)}/${String(options.runs)} ${JSON.stringify(runTotals(entry, runs.at(-1)))}\n`);
        }
      }
      if (options.evalRuns > 0) {
        measured.eval = await scoreLive(context, entry, options.evalRuns);
        save();
        process.stderr.write(`${entry.id} eval ${String(measured.eval.correct)}/${String(measured.eval.total)}\n`);
      }
    }
    report.usageAfter = await rpc(socketPath, "usage.list", {}).catch((error) => String(error));
    save();
  } finally {
    if (context !== undefined) await stopServe(context.serve);
    if (context !== undefined && options.dump !== null) writeFileSync(path.join(options.dump, "server.log"), context.serve.stderr);
    await proxy.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:cost-live: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
