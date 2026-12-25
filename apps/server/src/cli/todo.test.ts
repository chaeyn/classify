import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLASSIFY_COMMANDS, FeatureMissingError, METHOD_NAMES } from "@chaeyn/classify-protocol";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { callMethod } from "./client.js";
import { parseArgs, run, USAGE } from "./run.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify todo", () => {
  it("parses add, list, done, and rm", () => {
    expect(parseArgs(["todo", "add", "Buy", "milk"])).toEqual({
      command: "todo",
      todo: { action: "add", text: "Buy milk", brief: false },
    });
    expect(parseArgs(["todo", "add", "--brief", "Send invoice"])).toEqual({
      command: "todo",
      todo: { action: "add", text: "Send invoice", brief: true },
    });
    expect(parseArgs(["todo", "add", "Buy", "milk", "--brief"])).toEqual({
      command: "todo",
      todo: { action: "add", text: "Buy milk", brief: true },
    });
    expect(parseArgs(["todo", "list"])).toEqual({ command: "todo", todo: { action: "list" } });
    expect(parseArgs(["todo", "done", "todo-1"])).toEqual({
      command: "todo",
      todo: { action: "done", id: "todo-1" },
    });
    expect(parseArgs(["todo", "rm", "todo-1"])).toEqual({
      command: "todo",
      todo: { action: "rm", id: "todo-1" },
    });
  });

  it("refuses missing text and ids, extra arguments, and unknown options", () => {
    for (const argv of [
      ["todo"],
      ["todo", "add"],
      ["todo", "add", "--brief"],
      ["todo", "add", "   "],
      ["todo", "add", "--nope", "text"],
      ["todo", "list", "extra"],
      ["todo", "done"],
      ["todo", "done", "--brief"],
      ["todo", "done", "todo-1", "extra"],
      ["todo", "rm"],
      ["todo", "rm", "todo-1", "extra"],
      ["todo", "other"],
    ]) {
      expect(() => parseArgs(argv), argv.join(" ")).toThrow();
    }
  });

  it("is in the usage text and covers every todo method", () => {
    expect(USAGE).toContain("todo add [--brief] <text>");
    expect(USAGE).toContain("todo list");
    expect(USAGE).toContain("todo done <id>");
    expect(USAGE).toContain("todo rm <id>");
    for (const method of METHOD_NAMES.filter((name) => name.startsWith("todo."))) {
      expect(CLASSIFY_COMMANDS.some((entry) => entry.method === method), method).toBe(true);
    }
  });

  it("adds, lists, completes, and removes todos through the CLI", async () => {
    const { home, dataDir } = tempHome();
    const now = new Date(2026, 11, 25, 9, 0);
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      now: () => now,
    });
    running.push(daemon);
    const env = { MARU_HOME: dataDir };

    const empty = await run(["todo", "list"], { env, home });
    expect(empty).toEqual({ exitCode: 0, stdout: "2026-12-25\nno todos\n", stderr: "" });

    const first = await run(["todo", "add", "Buy", "milk"], { env, home });
    expect(first.exitCode).toBe(0);
    expect(first.stderr).toBe("");
    const firstMatch = /^added (\S+) {2}Buy milk\n$/.exec(first.stdout);
    if (firstMatch === null) throw new Error(`unexpected add output: ${first.stdout}`);
    const firstId = firstMatch[1] ?? "";
    const second = await run(["todo", "add", "--brief", "Send invoice"], { env, home });
    expect(second.exitCode).toBe(0);
    const secondMatch = /^added (\S+) {2}Send invoice\n$/.exec(second.stdout);
    if (secondMatch === null) throw new Error(`unexpected add output: ${second.stdout}`);
    const secondId = secondMatch[1] ?? "";

    const listed = await run(["todo", "list"], { env, home });
    expect(listed).toEqual({
      exitCode: 0,
      stdout: `2026-12-25\n[ ]  ${firstId}  Buy milk\n[ ]  ${secondId}  Send invoice\n`,
      stderr: "",
    });
    const stored = await callMethod(daemon.socketPath, "todo.list", {});
    expect(stored.todos.map((todo) => [todo.text, todo.source])).toEqual([
      ["Buy milk", "chat"],
      ["Send invoice", "brief"],
    ]);

    const done = await run(["todo", "done", firstId], { env, home });
    expect(done).toEqual({ exitCode: 0, stdout: `done ${firstId}  Buy milk\n`, stderr: "" });
    const afterDone = await run(["todo", "list"], { env, home });
    expect(afterDone.stdout).toBe(
      `2026-12-25\n[ ]  ${secondId}  Send invoice\n[x]  ${firstId}  Buy milk\n`,
    );

    const removed = await run(["todo", "rm", secondId], { env, home });
    expect(removed).toEqual({ exitCode: 0, stdout: `removed ${secondId}\n`, stderr: "" });
    expect((await run(["todo", "list"], { env, home })).stdout).toBe(
      `2026-12-25\n[x]  ${firstId}  Buy milk\n`,
    );
  });

  it("names the server update when the server predates todos", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-todo-old-"));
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
      const env = { MARU_HOME: dir };
      const expected = "classify: This needs a newer Classify Server. Update Classify Server.\n";
      expect(new FeatureMissingError({ side: "server", feature: "todo.list" }).message).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
      for (const argv of [
        ["todo", "list"],
        ["todo", "add", "Buy", "milk"],
        ["todo", "done", "todo-1"],
        ["todo", "rm", "todo-1"],
      ]) {
        const result = await run(argv, { env, home: dir });
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(expected);
      }
      expect(methods).toEqual(["todo.list", "todo.add", "todo.set", "todo.remove"]);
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
