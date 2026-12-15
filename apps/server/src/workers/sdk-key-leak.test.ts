import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callMethod } from "../cli/client.js";
import { setSdkLoader } from "../engines/claude-sdk.js";
import { apiError, assistantText, success, toolUse, SESSION } from "../engines/claude-sdk-fake.test-util.js";
import { until } from "./copilot-world.test-util.js";
import { API_KEY, bootSdkWorld, closeSdkWorlds, readWorker, startSdk } from "./sdk-world.test-util.js";

const spawned = vi.hoisted(() => [] as string[]);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const note = (command: unknown, args: unknown): void => {
    spawned.push(JSON.stringify([command, Array.isArray(args) ? args : []]));
  };
  return {
    ...actual,
    spawn: ((command: string, args?: readonly string[], ...rest: never[]) => {
      note(command, args);
      return (actual.spawn as (...all: unknown[]) => unknown)(command, args, ...rest);
    }) as typeof actual.spawn,
    spawnSync: ((command: string, args?: readonly string[], ...rest: never[]) => {
      note(command, args);
      return (actual.spawnSync as (...all: unknown[]) => unknown)(command, args, ...rest);
    }) as typeof actual.spawnSync,
    execFile: ((command: string, args?: readonly string[], ...rest: never[]) => {
      note(command, args);
      return (actual.execFile as (...all: unknown[]) => unknown)(command, args, ...rest);
    }) as typeof actual.execFile,
  };
});

afterEach(async () => {
  setSdkLoader(null);
  await closeSdkWorlds();
  spawned.length = 0;
});

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (info === undefined) continue;
    if (info.isDirectory()) found.push(...filesUnder(path));
    else if (info.isFile()) found.push(path);
  }
  return found;
}

describe("the API key never leaves the child environment", () => {
  it("is absent from every file, log, spawned argument list, transcript, and approval, while both SDK paths still get it in env", async () => {
    const world = await bootSdkWorld();
    setSdkLoader(() => Promise.resolve(world.sdk));

    world.sdk.onQuery = (query) => {
      query.push(assistantText(`the key is ${API_KEY}`), success(`the key is ${API_KEY}`));
    };
    await callMethod(world.daemon.socketPath, "conversation.send", { conversation: "conv-1", id: "msg-1", text: "hello" });
    const answered = await until(
      () => callMethod(world.daemon.socketPath, "conversation.read", { conversation: "conv-1" }),
      (value) => value.messages.some((message) => message.kind === "assistant"),
      "the SDK answer",
    );
    const main = world.sdk.queries[0];
    expect(main?.options.env["ANTHROPIC_API_KEY"]).toBe(API_KEY);
    expect(main?.options.mcpServers?.["maru"]?.type).toBe("sdk");
    expect(spawned.some((line) => line.includes("mcp-stdio"))).toBe(false);
    expect(JSON.stringify(answered.messages)).not.toContain(API_KEY);

    world.sdk.onQuery = null;
    await startSdk(world, "wrk-leak", "work on it");
    const worker = world.sdk.queries.at(-1);
    expect(worker?.options.env["ANTHROPIC_API_KEY"]).toBe(API_KEY);
    worker?.push(
      assistantText(`using ${API_KEY}`),
      toolUse("t1", "Bash", { command: `curl -H "x-api-key: ${API_KEY}" https://api.anthropic.com` }),
      apiError(`API Error: 401 invalid x-api-key ${API_KEY}`, 401),
    );
    const failed = await until(() => readWorker(world, "wrk-leak"), (item) => item.status === "failed", "the failed Worker");
    expect(failed.progress ?? "").not.toContain(API_KEY);
    const gate = worker?.options.canUseTool;
    const asked = gate?.("Bash", { command: `echo ${API_KEY}` }, { signal: new AbortController().signal });
    const approvals = await until(
      () => callMethod(world.daemon.socketPath, "approval.list", {}),
      (value) => value.approvals.some((item) => item.state === "pending"),
      "the approval",
    );
    const pending = approvals.approvals.find((item) => item.state === "pending");
    await callMethod(world.daemon.socketPath, "approval.resolve", { id: pending?.id ?? "", decision: "deny", key: "k-leak-1" });
    await asked;

    const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
    const rows = failed.transcript === null ? { messages: [] } : await callMethod(world.daemon.socketPath, "conversation.read", { conversation: failed.transcript });
    for (const [what, text] of [
      ["the Worker list", JSON.stringify(workers)],
      ["the Worker transcript", JSON.stringify(rows)],
      ["the approvals", JSON.stringify(approvals)],
      ["the daemon log", world.logs.join("\n")],
      ["the spawned argument lists", spawned.join("\n")],
    ] as const) {
      expect(text, what).not.toContain(API_KEY);
    }

    await world.daemon.close();
    for (const root of [world.dataDir, world.home, world.box]) {
      for (const file of filesUnder(root)) {
        expect(readFileSync(file).includes(API_KEY), file).toBe(false);
      }
    }
    expect(SESSION.length).toBeGreaterThan(0);
  }, 60_000);
});
