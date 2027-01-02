import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { featureMissingText } from "@chaeyn/classify-protocol";
import { callMethod } from "./client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { openDatabase } from "../db/database.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { parseArgs, run } from "./run.js";
import { WORKER_USAGE } from "./worker.js";

const running: RunningDaemon[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify worker", () => {
  it("accepts an ordered batch and rejects forward references before dispatch", () => {
    const start = ["worker", "start", "--title", "A", "--kind", "local-agent", "--prompt", "build", "--folder", "/repo", "--engine", "claude", "--batch"];
    const batch = { slots: 2, tasks: [{ title: "B", prompt: "test", after: [0] }] };
    expect(parseArgs([...start, JSON.stringify(batch)])).toMatchObject({ worker: { batch } });
    expect(() => parseArgs([...start, JSON.stringify({ tasks: [{ title: "B", prompt: "test", after: [1] }] })])).toThrow("dependencies");
    expect(parseArgs(["bot", "message", "--require", "merge", "dev", "ship"])).toMatchObject({ bot: { require: "merge" } });
  });

  it("parses the worker commands", async () => {
    expect(parseArgs(["worker", "ls", "--bot", "bot-1"])).toEqual({
      command: "worker",
      worker: { action: "ls", bot: "bot-1" },
    });
    expect(parseArgs(["worker", "ls", "--finished-before", "2026-06-01T12:00:00.000Z"])).toEqual({
      command: "worker",
      worker: { action: "ls", finishedBefore: "2026-06-01T12:00:00.000Z" },
    });
    expect(
      parseArgs([
        "worker",
        "start",
        "--title",
        "Review",
        "--kind",
        "cloud-agent",
        "--prompt",
        "Look",
        "--id",
        "wrk-1",
        "--bot",
        "bot-1",
        "--conversation",
        "conv-1",
        "--engine",
        "codex",
        "--model",
        "model-a",
        "--folder",
        "/srv/work",
        "--device",
        "dev-1",
        "--status",
        "queued",
        "--url",
        "https://example.com/job/1",
        "--pr",
        "https://example.com/pull/1",
        "--log",
        "job.log",
      ]),
    ).toEqual({
      command: "worker",
      worker: {
        action: "start",
        id: "wrk-1",
        bot: "bot-1",
        conversation: "conv-1",
        title: "Review",
        kind: "cloud-agent",
        prompt: "Look",
        engine: "codex",
        model: "model-a",
        folder: "/srv/work",
        device: "dev-1",
        status: "queued",
        links: { url: "https://example.com/job/1", prUrl: "https://example.com/pull/1", logPath: "job.log" },
      },
    });
    expect(
      parseArgs([
        "worker",
        "start",
        "--title",
        "Evaluation",
        "--kind",
        "command",
        "--command",
        "python eval.py",
        "--progress-file",
        "reports/progress.md",
        "--progress-every",
        "15",
        "--folder",
        "/srv/work",
        "--device",
        "dev-1",
        "--env",
        "TEST_TOKEN",
        "--id",
        "wrk-cmd",
      ]),
    ).toEqual({
      command: "worker",
      worker: {
        action: "start",
        title: "Evaluation",
        kind: "command",
        command: "python eval.py",
        progressFile: "reports/progress.md",
        progressEverySeconds: 15,
        folder: "/srv/work",
        device: "dev-1",
        env: ["TEST_TOKEN"],
        id: "wrk-cmd",
      },
    });
    expect(
      parseArgs(["worker", "start", "--title", "Eval", "--kind", "command", "--command", "sh eval.sh", "--prompt", "Run the evaluation"]),
    ).toEqual({
      command: "worker",
      worker: {
        action: "start",
        title: "Eval",
        kind: "command",
        command: "sh eval.sh",
        prompt: "Run the evaluation",
      },
    });
    expect(() => parseArgs(["worker", "start", "--title", "Eval", "--kind", "command"])).toThrow("a command Worker needs --command");
    for (const flags of [
      ["--engine", "claude"],
      ["--model", "model-a"],
      ["--account", "claude-2"],
      ["--worktree"],
      ["--no-worktree"],
      ["--adapter", "cursor-cloud", "--adapter-arg", "agent-id=agent-1"],
    ]) {
      expect(() =>
        parseArgs(["worker", "start", "--title", "Eval", "--kind", "command", "--command", "true", ...flags]),
      ).toThrow("cannot be used with --kind command");
    }
    expect(() =>
      parseArgs(["worker", "start", "--title", "Eval", "--kind", "command", "--command", "true", "--progress-every", "0"]),
    ).toThrow("--progress-every must be 1 to 300 seconds");
    expect(() =>
      parseArgs(["worker", "start", "--title", "Eval", "--kind", "command", "--command", "true", "--progress-every", "301"]),
    ).toThrow("--progress-every must be 1 to 300 seconds");
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--command", "true"])).toThrow(
      "go only to --kind command",
    );
    expect(() => parseArgs(["worker", "update", "--id", "wrk-1", "--progress-file", "p.md"])).toThrow("usage: classify worker update --id <id>");
    expect(parseArgs(["worker", "steer", "--id", "wrk-1", "look", "here"])).toEqual({
      command: "worker",
      worker: { action: "steer", id: "wrk-1", text: "look here" },
    });
    expect(parseArgs(["worker", "finish", "--id", "wrk-1", "--status", "done"])).toEqual({
      command: "worker",
      worker: { action: "finish", id: "wrk-1", status: "done" },
    });
    expect(parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--engine", "claude", "--account", "claude-2"])).toEqual({
      command: "worker",
      worker: { action: "start", title: "T", kind: "local-agent", prompt: "p", engine: "claude", account: "claude-2" },
    });
    expect(
      parseArgs([
        "worker",
        "start",
        "--title",
        "T",
        "--kind",
        "local-agent",
        "--prompt",
        "p",
        "--engine",
        "dsh",
        "--account",
        "acct-key",
        "--model",
        "deepseek-v4-test",
      ]),
    ).toEqual({
      command: "worker",
      worker: {
        action: "start",
        title: "T",
        kind: "local-agent",
        prompt: "p",
        engine: "dsh",
        account: "acct-key",
        model: "deepseek-v4-test",
      },
    });
    expect(WORKER_USAGE).toContain("worker start --kind local-agent --engine dsh --account <api-key account>");
    expect(parseArgs(["worker", "start", "--title", "T", "--kind", "cloud-agent", "--prompt", "p", "--without-team-rules"])).toEqual({
      command: "worker",
      worker: { action: "start", title: "T", kind: "cloud-agent", prompt: "p", withoutTeamRules: true },
    });
    expect(parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--without-pstack"])).toEqual({
      command: "worker",
      worker: { action: "start", title: "T", kind: "local-agent", prompt: "p", withoutPstack: true },
    });
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--without-pstack", "--without-pstack"])).toThrow(
      "repeat --without-pstack",
    );
    expect(parseArgs(["worker", "rerun", "--id", "wrk-1"])).toEqual({
      command: "worker",
      worker: { action: "rerun", id: "wrk-1" },
    });
    expect(parseArgs(["worker", "rerun", "--id", "wrk-1", "--with-pstack"])).toEqual({
      command: "worker",
      worker: { action: "rerun", id: "wrk-1", withoutPstack: false },
    });
    expect(parseArgs(["worker", "rerun", "--id", "wrk-1", "--without-pstack"])).toEqual({
      command: "worker",
      worker: { action: "rerun", id: "wrk-1", withoutPstack: true },
    });
    expect(() => parseArgs(["worker", "rerun", "--id", "wrk-1", "--with-pstack", "--without-pstack"])).toThrow(
      "--with-pstack and --without-pstack cannot be combined",
    );
    expect(() => parseArgs(["worker", "rerun", "--id", "wrk-1", "--with-pstack", "--with-pstack"])).toThrow("repeat --with-pstack");
    expect(() => parseArgs(["worker", "rerun", "--id", "wrk-1", "--without-pstack", "--without-pstack"])).toThrow(
      "repeat --without-pstack",
    );
    expect(parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--worktree"])).toEqual({
      command: "worker",
      worker: { action: "start", title: "T", kind: "local-agent", prompt: "p", worktree: true },
    });
    expect(parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--no-worktree"])).toEqual({
      command: "worker",
      worker: { action: "start", title: "T", kind: "local-agent", prompt: "p", worktree: false },
    });
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "local-agent", "--prompt", "p", "--worktree", "--no-worktree"])).toThrow(
      "--worktree and --no-worktree cannot be combined",
    );
    expect(() => parseArgs(["worker", "update", "--id", "wrk-1", "--worktree"])).toThrow("usage: classify worker update --id <id>");
    expect(parseArgs(["worker", "switch", "--id", "wrk-1", "--account", "claude-2"])).toEqual({
      command: "worker",
      worker: { action: "switch", id: "wrk-1", account: "claude-2" },
    });
    expect(parseArgs(["worker", "default", "ls"])).toEqual({
      command: "worker",
      worker: { action: "default-ls" },
    });
    expect(parseArgs(["worker", "default", "set", "--bot", "bot-1", "--engine", "claude", "--model", "deep"])).toEqual({
      command: "worker",
      worker: { action: "default-set", scope: "bot", target: "bot-1", engine: "claude", model: "deep" },
    });
    expect(parseArgs(["worker", "default", "set", "--workspace=/srv/work", "--model", "fast"])).toEqual({
      command: "worker",
      worker: { action: "default-set", scope: "workspace", target: "/srv/work", model: "fast" },
    });
    expect(parseArgs(["worker", "default", "clear", "--bot", "bot-1"])).toEqual({
      command: "worker",
      worker: { action: "default-clear", scope: "bot", target: "bot-1" },
    });
    expect(() => parseArgs(["worker", "default"])).toThrow("usage: classify worker default ls | set | clear");
    expect(() => parseArgs(["worker", "default", "set", "--bot", "bot-1"])).toThrow(/worker default set/);
    expect(() => parseArgs(["worker", "default", "set", "--engine", "claude"])).toThrow(/worker default set/);
    expect(() => parseArgs(["worker", "default", "set", "--bot", "bot-1", "--workspace", "/srv/work", "--engine", "claude"])).toThrow(/worker default set/);
    expect(() => parseArgs(["worker", "default", "clear", "--bot", "bot-1", "--workspace", "/srv/work"])).toThrow(/worker default clear/);
    expect(() => parseArgs(["worker", "default", "clear", "--bot", "bot-1", "--engine", "claude"])).toThrow(/worker default clear/);
    expect(() => parseArgs(["worker", "default", "ls", "extra"])).toThrow("worker default ls takes no arguments");
    expect(() => parseArgs(["worker", "switch", "--id", "wrk-1"])).toThrow("usage: classify worker switch --id <id> --account <id>");
    expect(() => parseArgs(["worker", "update", "--id", "wrk-1", "--account", "claude-2"])).toThrow("usage: classify worker update --id <id>");
    expect(() => parseArgs(["worker"])).toThrow("usage: classify worker ls | start | update | finish | inbox | steer | stop | rerun | dismiss | switch | default");
    expect(() => parseArgs(["worker", "start", "--title", "T"])).toThrow("worker start needs --title, --kind, and --prompt");
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "cron", "--prompt", "p"])).toThrow(/--kind must be/);
    expect(() => parseArgs(["worker", "finish", "--id", "wrk-1", "--status", "stale"])).toThrow("--status must be done, failed, or cancelled");
    expect(() => parseArgs(["worker", "steer", "--id", "wrk-1"])).toThrow("usage: classify worker steer --id <id> <text>");
    expect(() => parseArgs(["worker", "ls", "--finished-before", "tomorrow"])).toThrow(/ISO 8601/);
    const help = await run(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("worker ls");
    expect(help.stdout).toContain("worker dismiss");
    expect(help.stdout).toContain("worker switch --id <id> --account <id>");
    expect(help.stdout).toContain("worker default set");
    expect(help.stdout).toContain("adapter key set");
    expect(help.stdout).toContain("--kind command --title <title> --command <sh>");
    expect(help.stdout).toContain("--progress-file <relative path>");
    expect(help.stdout).toContain("--without-pstack");
    expect(help.stdout).toContain("--with-pstack");
    const usage = await run(["worker", "start", "--title", "T"]);
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain("worker start needs --title, --kind, and --prompt");
  });

  it("parses the adapter flags and refuses an adapter argument with no adapter", () => {
    expect(parseArgs([
      "worker",
      "start",
      "--title",
      "Cloud",
      "--kind",
      "cloud-agent",
      "--prompt",
      "Watch",
      "--adapter",
      "cursor-cloud",
      "--adapter-arg",
      "agent-id=agent-1",
      "--adapter-arg",
      "every=15",
    ])).toEqual({
      command: "worker",
      worker: {
        action: "start",
        title: "Cloud",
        kind: "cloud-agent",
        prompt: "Watch",
        adapter: { name: "cursor-cloud", agentId: "agent-1", everySeconds: 15 },
      },
    });
    expect(parseArgs([
      "worker",
      "start",
      "--title",
      "CI",
      "--kind",
      "ci",
      "--prompt",
      "Watch",
      "--adapter",
      "github",
      "--adapter-arg",
      "repo=example/repo",
      "--adapter-arg",
      "run-id=99",
    ])).toMatchObject({ worker: { adapter: { name: "github", repo: "example/repo", runId: "99" } } });
    expect(parseArgs([
      "worker",
      "start",
      "--title",
      "PR",
      "--kind",
      "pr",
      "--prompt",
      "Watch",
      "--adapter",
      "github",
      "--adapter-arg=repo=example/repo",
      "--adapter-arg=pr=7",
    ])).toMatchObject({ worker: { adapter: { name: "github", repo: "example/repo", pr: "7" } } });
    expect(parseArgs(["adapter", "key", "set", "github"])).toEqual({
      command: "adapter",
      adapter: { action: "key-set", name: "github" },
    });
    expect(parseArgs(["adapter", "key", "rm", "cursor-cloud"])).toEqual({
      command: "adapter",
      adapter: { action: "key-rm", name: "cursor-cloud" },
    });
    expect(() => parseArgs(["adapter", "key", "set", "jenkins"])).toThrow("unknown adapter jenkins");
    expect(() => parseArgs(["adapter", "key"])).toThrow(/classify adapter key set/);
    expect(() => parseArgs(["adapter", "key", "set"])).toThrow(/classify adapter key set/);
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "other", "--prompt", "p", "--adapter-arg", "repo=a/b"])).toThrow(
      "--adapter-arg needs --adapter",
    );
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "other", "--prompt", "p", "--adapter", "jenkins"])).toThrow(
      /--adapter must be/,
    );
    expect(() => parseArgs(["worker", "start", "--title", "T", "--kind", "other", "--prompt", "p", "--adapter", "cursor-cloud"])).toThrow(
      /agent-id/,
    );
    expect(() => parseArgs([
      "worker",
      "start",
      "--title",
      "T",
      "--kind",
      "ci",
      "--prompt",
      "p",
      "--adapter",
      "github",
      "--adapter-arg",
      "repo=example/repo",
    ])).toThrow(/run-id=<id> or --adapter-arg pr=<number>/);
    expect(() => parseArgs([
      "worker",
      "start",
      "--title",
      "T",
      "--kind",
      "ci",
      "--prompt",
      "p",
      "--adapter",
      "github",
      "--adapter-arg",
      "repo=example/repo",
      "--adapter-arg",
      "run-id=99",
      "--adapter-arg",
      "pr=7",
    ])).toThrow(/run-id=<id> or --adapter-arg pr=<number>/);
    expect(() => parseArgs([
      "worker",
      "start",
      "--title",
      "T",
      "--kind",
      "cloud-agent",
      "--prompt",
      "p",
      "--adapter",
      "cursor-cloud",
      "--adapter-arg",
      "agent-id=a",
      "--adapter-arg",
      "every=0",
    ])).toThrow(/every=<seconds>/);
    expect(() => parseArgs([
      "worker",
      "start",
      "--title",
      "T",
      "--kind",
      "cloud-agent",
      "--prompt",
      "p",
      "--adapter",
      "cursor-cloud",
      "--adapter-arg",
      "agent-id=a",
      "--adapter-arg",
      "nope=1",
    ])).toThrow("unknown adapter argument nope");
    expect(() => parseArgs([
      "worker",
      "start",
      "--title",
      "T",
      "--kind",
      "cloud-agent",
      "--prompt",
      "p",
      "--adapter",
      "cursor-cloud",
      "--adapter-arg",
      "agent-id=a",
      "--adapter-arg",
      "agent-id=b",
    ])).toThrow("repeat --adapter-arg agent-id");
    expect(() => parseArgs([
      "worker",
      "update",
      "--id",
      "wrk-1",
      "--adapter",
      "github",
      "--adapter-arg",
      "repo=example/repo",
    ])).toThrow("usage: classify worker update --id <id>");
  });

  it("starts, updates, and finishes a worker through the socket", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      loadProvider: () => Promise.resolve({ provider: immediate(), account: account() }),
    });
    running.push(daemon);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    extra.push(db);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    await callMethod(daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Bot",
      chain: [{ account: "acct-1", model: "model-a" }],
    });
    const env = { MARU_HOME: dataDir };
    const cli = (argv: string[]) => run(argv, { env, home, platform: "linux" });

    expect((await cli(["worker", "ls", "--bot", "bot-1"])).stdout).toBe("");
    const started = await cli([
      "worker",
      "start",
      "--bot",
      "bot-1",
      "--id",
      "wrk-1",
      "--title",
      "Job",
      "--kind",
      "cloud-agent",
      "--prompt",
      "Review",
    ]);
    expect(started).toEqual({ exitCode: 0, stdout: "started wrk-1\n", stderr: "" });
    const generated = await cli(["worker", "start", "--bot", "bot-1", "--title", "Gen", "--kind", "other", "--prompt", "go"]);
    expect(generated.exitCode).toBe(0);
    expect(generated.stdout).toMatch(/^started [0-9a-f-]{36}\n$/);
    const listed = await cli(["worker", "ls", "--bot", "bot-1"]);
    expect(listed.stdout).toContain("wrk-1  running  bot-1  Job\n");
    const updated = await cli(["worker", "update", "--id", "wrk-1", "--progress", "half", "--activity", "reading"]);
    expect(updated).toEqual({ exitCode: 0, stdout: "updated wrk-1\n", stderr: "" });
    expect(await cli(["worker", "update", "--id", "wrk-1", "--progress", "p".repeat(4000)])).toEqual({
      exitCode: 0,
      stdout: "updated wrk-1\n",
      stderr: "",
    });
    const tooLong = await cli(["worker", "update", "--id", "wrk-1", "--progress", "p".repeat(4001)]);
    expect(tooLong.exitCode).toBe(1);
    expect(await cli(["worker", "steer", "--id", "wrk-1", "look", "here"])).toEqual({
      exitCode: 0,
      stdout: "steered wrk-1\n",
      stderr: "",
    });
    expect(await cli(["worker", "stop", "--id", "wrk-1"])).toEqual({ exitCode: 0, stdout: "stopped wrk-1\n", stderr: "" });
    expect((await cli(["worker", "inbox", "--id", "wrk-1"])).stdout).toBe("steer look here\nstop\n");
    expect((await cli(["worker", "inbox", "--id", "wrk-1"])).stdout).toBe("");
    const finished = await cli(["worker", "finish", "--id", "wrk-1", "--status", "done"]);
    expect(finished).toEqual({ exitCode: 0, stdout: "finished wrk-1\n", stderr: "" });
    expect((await cli(["worker", "ls", "--bot", "bot-1"])).stdout).toContain("wrk-1  cancelled  bot-1  Job\n");
    expect(await cli(["worker", "dismiss", "--id", "wrk-1"])).toEqual({ exitCode: 0, stdout: "dismissed wrk-1\n", stderr: "" });
    expect(await cli(["worker", "rerun", "--id", "wrk-1"])).toEqual({ exitCode: 0, stdout: "reran wrk-1\n", stderr: "" });
    expect((await cli(["worker", "ls", "--bot", "bot-1"])).stdout).toContain("wrk-1  running  bot-1  Job\n");
    const missing = await cli(["worker", "start", "--title", "T", "--kind", "other", "--prompt", "p"]);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toBe("classify: a start needs a bot\n");
    expect(db.prepare("SELECT id FROM turns WHERE trigger = 'worker'").all()).toEqual([]);
    expect(await cli(["worker", "default", "ls"])).toEqual({ exitCode: 0, stdout: "no Worker defaults\n", stderr: "" });
    expect(await cli(["worker", "default", "set", "--bot", "bot-1", "--engine", "claude", "--model", "deep"])).toEqual({
      exitCode: 0,
      stdout: "set bot  bot-1  engine claude  model deep\n",
      stderr: "",
    });
    expect(await cli(["worker", "default", "set", "--workspace", "/srv/work", "--model", "fast"])).toEqual({
      exitCode: 0,
      stdout: "set workspace  /srv/work  engine -  model fast\n",
      stderr: "",
    });
    expect((await cli(["worker", "default", "ls"])).stdout).toBe(
      "bot  bot-1  engine claude  model deep\nworkspace  /srv/work  engine -  model fast\n",
    );
    expect(await cli(["worker", "default", "clear", "--workspace", "/srv/work"])).toEqual({
      exitCode: 0,
      stdout: "cleared workspace  /srv/work\n",
      stderr: "",
    });
    const unknownBot = await cli(["worker", "default", "set", "--bot", "bot-none", "--engine", "claude"]);
    expect(unknownBot.exitCode).toBe(1);
    expect(unknownBot.stderr).toContain("no bot bot-none");
  });
});

describe("classify worker pstack output", () => {
  it("shows pstack state and sends withoutPstack flags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-worker-pstack-"));
    const socketPath = join(dir, "server.sock");
    const at = "2026-01-02T03:04:05.000Z";
    const base = {
      bot: "bot-1",
      conversation: "conv-1",
      turn: null,
      engine: "claude",
      prompt: "Fix the test",
      status: "running",
      progress: null,
      activity: null,
      stopRequested: false,
      seen: true,
      device: "dev-1",
      folder: "/srv/work",
      placement: null,
      tmux: null,
      transcript: null,
      capabilities: ["steer", "stop", "rerun", "terminal"],
      links: null,
      startedAt: at,
      updatedAt: at,
    };
    const active = {
      ...base,
      id: "wrk-active",
      kind: "local-agent",
      title: "Active",
      pstack: { state: "active", version: "0.15.51", entry: "default" },
    };
    const disabled = {
      ...base,
      id: "wrk-disabled",
      status: "done",
      kind: "local-agent",
      title: "Disabled",
      pstack: { state: "disabled", reason: "pstack is off for this Worker (opted out with --without-pstack)." },
    };
    const calls: { readonly method: string; readonly params: Record<string, unknown> }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: Record<string, unknown> };
        calls.push({ method, params });
        const result =
          method === "worker.list"
            ? { workers: [active, disabled] }
            : method === "worker.start"
              ? active
              : method === "worker.rerun"
                ? disabled
                : {};
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, ok: true, result }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const listed = await run(["worker", "ls", "--bot", "bot-1"], { env: { MARU_HOME: dir }, home: dir });
      expect(listed.stdout).toBe(
        "wrk-active  running  bot-1  Active  pstack active 0.15.51 default\n" +
          "wrk-disabled  done  bot-1  Disabled  pstack disabled: pstack is off for this Worker (opted out with --without-pstack).\n",
      );
      const started = await run(
        ["worker", "start", "--title", "Active", "--kind", "local-agent", "--prompt", "Fix", "--without-pstack"],
        { env: { MARU_HOME: dir }, home: dir },
      );
      expect(started.stdout).toBe("started wrk-active  pstack active 0.15.51 default\n");
      const rerun = await run(["worker", "rerun", "--id", "wrk-active", "--without-pstack"], {
        env: { MARU_HOME: dir },
        home: dir,
      });
      expect(rerun.stdout).toBe(
        "reran wrk-disabled  pstack disabled: pstack is off for this Worker (opted out with --without-pstack).\n",
      );
      expect(calls.find((call) => call.method === "worker.start")?.params).toMatchObject({ withoutPstack: true });
      expect(calls.find((call) => call.method === "worker.rerun")?.params).toMatchObject({ withoutPstack: true });
      const withPstack = await run(["worker", "rerun", "--id", "wrk-active", "--with-pstack"], {
        env: { MARU_HOME: dir },
        home: dir,
      });
      expect(withPstack.exitCode).toBe(0);
      expect(calls.filter((call) => call.method === "worker.rerun").at(-1)?.params).toMatchObject({ withoutPstack: false });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("classify worker defaults on an old server", () => {
  it("prints the update message for ls, set, and clear, not a raw error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-worker-default-old-"));
    const socketPath = join(dir, "server.sock");
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        methods.push(method);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const listed = await run(["worker", "default", "ls"], { env: { MARU_HOME: dir }, home: dir });
      expect(listed.exitCode).toBe(1);
      expect(listed.stdout).toBe("");
      expect(listed.stderr).toBe(`classify: ${featureMissingText({ side: "server", feature: "worker.default.list" })}\n`);
      const set = await run(["worker", "default", "set", "--bot", "bot-1", "--engine", "claude"], {
        env: { MARU_HOME: dir },
        home: dir,
      });
      expect(set.exitCode).toBe(1);
      expect(set.stderr).toBe(`classify: ${featureMissingText({ side: "server", feature: "worker.default.set" })}\n`);
      const clear = await run(["worker", "default", "clear", "--bot", "bot-1"], { env: { MARU_HOME: dir }, home: dir });
      expect(clear.exitCode).toBe(1);
      expect(clear.stderr).toBe(`classify: ${featureMissingText({ side: "server", feature: "worker.default.clear" })}\n`);
      expect(methods).toEqual(["worker.default.list", "worker.default.set", "worker.default.clear"]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function immediate(): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream() {
      return events(reply("ok"));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-not-a-key",
  };
}

function reply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}
