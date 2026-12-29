import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acpEngine, acpPermissionChoice, acpPromptUsage, acpToolTitle, startAcpWorker, type AcpEngineConfig } from "./acp.js";
import { checkEngineContract } from "./contract.js";
import type { AcpWorker } from "./acp.js";
import { FAKE_ACP_AGENT } from "./acp-fake.test-util.js";

const dirs: string[] = [];
const workers: AcpWorker[] = [];

afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.stop();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture(): Promise<{
  readonly folder: string;
  readonly marks: string;
  readonly config: { readonly name: string; readonly label: string; readonly command: readonly string[]; readonly env: Readonly<Record<string, string>> };
}> {
  const folder = await mkdtemp(join(tmpdir(), "classify-acp-folder-"));
  const marks = await mkdtemp(join(tmpdir(), "classify-acp-marks-"));
  dirs.push(folder, marks);
  const script = join(folder, "fake-acp-agent.mjs");
  await writeFile(script, FAKE_ACP_AGENT, "utf8");
  return {
    folder,
    marks,
    config: { name: "grok", label: "Grok Build", command: [process.execPath, script], env: { ACP_FAKE_MARK: marks } },
  };
}

async function untilMark(path: string, value: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const text = await readFile(path, "utf8").catch(() => "");
    if (text === value) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function timeoutAfter(ms: number): Promise<null> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(null);
    }, ms);
  });
}

function started(worker: Promise<AcpWorker>): Promise<AcpWorker> {
  return worker.then((value) => {
    workers.push(value);
    return value;
  });
}

describe("acpEngine", () => {
  it("describes an engine from its configuration", () => {
    const engine = acpEngine({
      name: "grok",
      label: "Grok Build",
      command: ["grok-agent", "--acp"],
      modes: { guarded: [], full: ["--force"] },
    });
    expect(engine).toMatchObject({
      name: "grok",
      label: "Grok Build",
      bin: "grok-agent",
      versionArgs: ["--version"],
      signInArgs: null,
      transcript: "live",
    });
    expect(engine.modes).toEqual({ guarded: [], full: ["--force"] });
  });

  it("passes the engine contract with a launcher", () => {
    const engine = acpEngine({ name: "grok", label: "Grok Build", command: ["grok-agent"] });
    expect(checkEngineContract(engine, ["grok"])).toEqual([]);
    expect(checkEngineContract(engine, ["claude"])).toEqual(["no launcher"]);
  });

  it("refuses a command with no binary", () => {
    expect(() => acpEngine({ name: "grok", label: "Grok Build", command: [] })).toThrow("needs a command");
  });
});

describe("acpPermissionChoice", () => {
  it("answers a tool request by mode", () => {
    const options = [
      { optionId: "allow", kind: "allow_once" },
      { optionId: "reject", kind: "reject_once" },
    ];
    expect(acpPermissionChoice("guarded", options)).toEqual({ outcome: "selected", optionId: "allow" });
    expect(acpPermissionChoice("read-only", options)).toEqual({ outcome: "selected", optionId: "allow" });
    expect(acpPermissionChoice("guarded", [])).toEqual({ outcome: "cancelled" });
  });
});

const AGY: Pick<
  AcpEngineConfig,
  "detachedRequests" | "continueAfterSettle" | "deferWhileBackground" | "replyEndsWithUsage" | "usageOmitsCachedReads" | "runningToolTitles"
> = {
  detachedRequests: true,
  continueAfterSettle: true,
  deferWhileBackground: true,
  replyEndsWithUsage: true,
  usageOmitsCachedReads: true,
  runningToolTitles: true,
};

describe("agy transcript rules", () => {
  it("reads a running title as the tool name", () => {
    expect(acpToolTitle("Running delegate_task", true)).toBe("delegate_task");
    expect(acpToolTitle("Run mcp_t3-code_delegate_task", true)).toBe("delegate_task");
    expect(acpToolTitle("Run mcp_t3-code_delegate_task?", true)).toBe("delegate_task");
    expect(acpToolTitle("Run mcp_github_create_issue?", true)).toBe("create_issue");
    expect(acpToolTitle("Running Read", true)).toBe("Read");
    expect(acpToolTitle("Read", true)).toBe("Read");
    expect(acpToolTitle("Running Read", false)).toBe("Running Read");
  });

  it("adds cached reads back into input and keeps thoughts inside output", () => {
    expect(acpPromptUsage({ inputTokens: 9, outputTokens: 5, cachedReadTokens: 3, thoughtTokens: 2 }, true)).toEqual({
      input: 12,
      output: 5,
      cached: 3,
      thoughts: 2,
    });
    expect(acpPromptUsage({ inputTokens: 9, outputTokens: 5, cachedReadTokens: 3, thoughtTokens: 9 }, false)).toEqual({
      input: 9,
      output: 5,
      cached: 3,
      thoughts: 5,
    });
    expect(acpPromptUsage({ used: 1, size: 1 }, true)).toBeNull();
    expect(acpPromptUsage({ inputTokens: 1.5, outputTokens: 1 }, true)).toBeNull();
    expect(acpPromptUsage({ inputTokens: -1, outputTokens: 1 }, true)).toBeNull();
  });
});

describe("startAcpWorker", () => {
  it("starts a session in the folder and maps the first turn to rows", async () => {
    const { folder, marks, config } = await fixture();
    const worker = await started(startAcpWorker(config, { folder, prompt: "TOOL please" }));
    const turn = await worker.first;
    expect(turn.stopReason).toBe("end_turn");
    expect(worker.rows).toEqual([
      { kind: "user", text: "TOOL please" },
      { kind: "assistant", text: "working " },
      {
        kind: "step",
        id: "call-1",
        tool: "Read",
        summary: '{"path":"note.txt"}',
        state: "done",
        arguments: '{"path":"note.txt"}',
        stepKind: "read",
      },
      { kind: "assistant", text: "done" },
    ]);
    expect(await readFile(join(marks, "cwd"), "utf8")).toBe(folder);
    expect(worker.sessionId).toMatch(/^synthetic-session-/);
  });

  it("steers with a further prompt on the same session", async () => {
    const { folder, marks, config } = await fixture();
    const worker = await started(startAcpWorker(config, { folder, prompt: "first" }));
    await worker.first;
    const session = worker.sessionId;
    const second = await worker.steer("second");
    expect(second.stopReason).toBe("end_turn");
    expect(worker.sessionId).toBe(session);
    expect(worker.rows.filter((row) => row.kind === "user").map((row) => row.text)).toEqual(["first", "second"]);
    expect(worker.rows.at(-1)).toEqual({ kind: "assistant", text: "working done" });
    expect(await readFile(join(marks, "prompts"), "utf8")).toBe("2");
  });

  it("stops by cancelling the turn and ending the process", async () => {
    const { folder, marks, config } = await fixture();
    const worker = await started(startAcpWorker(config, { folder, prompt: "SLOW" }));
    const waiting = new Promise<void>((resolve) => {
      const stopListening = worker.onRows((rows) => {
        if (rows.some((row) => row.kind === "assistant" && row.text.includes("waiting"))) {
          stopListening();
          resolve();
        }
      });
    });
    await waiting;
    await worker.stop();
    await worker.exited;
    expect(await readFile(join(marks, "cancel"), "utf8")).toBe("cancel");
  });

  it("refuses a turn once stopped", async () => {
    const { folder, config } = await fixture();
    const worker = await started(startAcpWorker(config, { folder, prompt: "first" }));
    await worker.first;
    await worker.stop();
    await expect(worker.steer("second")).rejects.toThrow("stopped");
  });

  it("starts a CLI found in ~/.local/bin of HOME while PATH is /usr/bin:/bin", async () => {
    const { folder, marks, config } = await fixture();
    const home = join(folder, "home");
    const bin = join(home, ".local", "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "fake-acp"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(config.command[1] ?? "")}\n`);
    await chmod(join(bin, "fake-acp"), 0o755);
    const env = { HOME: home, PATH: "/usr/bin:/bin", npm_config_prefix: join(folder, "npm") };
    const worker = await started(startAcpWorker({ ...config, command: ["fake-acp"] }, { folder, prompt: "hello", env }));
    expect((await worker.first).stopReason).toBe("end_turn");
    expect(await readFile(join(marks, "cwd"), "utf8")).toBe(folder);
    await expect(
      startAcpWorker({ ...config, command: ["no-such-acp"] }, { folder, prompt: "hello", env }),
    ).rejects.toThrow(`Grok Build is not installed on this device. Checked: /usr/bin/no-such-acp, /bin/no-such-acp, ${bin}/no-such-acp, `);
  });

  it("keeps the turn open while a step is still running", async () => {
    const { folder, marks, config } = await fixture();
    let ended = false;
    const worker = await started(startAcpWorker(config, { folder, prompt: "HOLD" }));
    const done = worker.first.then(() => {
      ended = true;
    });
    await untilMark(join(marks, "prompts"), "1");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ended).toBe(false);
    expect(worker.rows.some((row) => row.kind === "step" && row.state === "running")).toBe(true);
    await done;
    expect(worker.rows.some((row) => row.kind === "step" && row.state === "running")).toBe(false);
    expect(worker.rows.some((row) => row.kind === "step" && row.state === "done")).toBe(true);
  });

  it("keeps the turn open until background work and the usage update finish", async () => {
    const { folder, marks, config } = await fixture();
    let ended = false;
    const worker = await started(startAcpWorker({ ...config, ...AGY, env: { ...config.env, ACP_FAKE_AGY: "late" } }, { folder, prompt: "go" }));
    const done = worker.first.then(() => {
      ended = true;
    });
    await untilMark(join(marks, "replied"), "1");
    expect(ended).toBe(false);
    await untilMark(join(marks, "settled"), "1");
    await done;
    expect(worker.rows.filter((row) => row.kind === "step" && row.tool !== "usage").map((row) => (row.kind === "step" ? row.tool : ""))).toEqual([
      "Read",
      "create_issue",
    ]);
    expect(worker.rows.find((row) => row.kind === "step" && row.tool === "usage")).toMatchObject({
      summary: '{"input":12,"output":5,"cached":3,"thoughts":2}',
      state: "done",
    });
  });

  it("ends a finished agy turn whose File steps never closed, and shows them done", async () => {
    const { folder, config } = await fixture();
    const worker = await started(startAcpWorker({ ...config, ...AGY, env: { ...config.env, ACP_FAKE_AGY: "orphans" } }, { folder, prompt: "go" }));
    const turn = await Promise.race([worker.first, timeoutAfter(3000)]);
    expect(turn).toMatchObject({ stopReason: "end_turn" });
    const files = worker.rows.filter((row) => row.kind === "step" && row.tool.startsWith("File"));
    expect(files).toHaveLength(2);
    expect(files.every((row) => row.kind === "step" && row.state === "done")).toBe(true);
    expect(worker.rows.some((row) => row.kind === "step" && row.state === "running")).toBe(false);
  });

  it("settles a held turn after the idle limit and closes the step that never reported back", async () => {
    const { folder, config } = await fixture();
    const worker = await started(
      startAcpWorker({ ...config, ...AGY, holdIdleMs: 400, env: { ...config.env, ACP_FAKE_AGY: "stuck" } }, { folder, prompt: "go" }),
    );
    let ended = false;
    void worker.first.then(() => {
      ended = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(ended).toBe(false);
    const turn = await Promise.race([worker.first, timeoutAfter(3000)]);
    expect(turn).toMatchObject({ stopReason: "end_turn" });
    expect(worker.rows.some((row) => row.kind === "step" && row.state === "running")).toBe(false);
  });

  it("still stops a slow turn that never sends usage", async () => {
    const { folder, config } = await fixture();
    const worker = await started(startAcpWorker({ ...config, ...AGY, env: { ...config.env, ACP_FAKE_AGY: "1" } }, { folder, prompt: "SLOW" }));
    const waiting = new Promise<void>((resolve) => {
      const stopListening = worker.onRows((rows) => {
        if (rows.some((row) => row.kind === "assistant" && row.text.includes("waiting"))) {
          stopListening();
          resolve();
        }
      });
    });
    await waiting;
    await worker.stop();
    await expect(worker.first).rejects.toThrow("stopped");
  });

  it("drains a large stderr write and still finishes the turn", async () => {
    const { folder, config } = await fixture();
    const worker = await started(
      startAcpWorker({ ...config, env: { ...config.env, ACP_FAKE_STDERR: "262144" } }, { folder, prompt: "hello" }),
    );
    expect((await worker.first).stopReason).toBe("end_turn");
  });

  it("fails sign-in when stderr prints a Google authorization URL before the session", async () => {
    const { folder, config } = await fixture();
    const url = `https://accounts.google.com/o/oauth2/auth?client_id=test-client.example.com&${"x".repeat(1024)}`;
    await expect(
      startAcpWorker(
        { ...config, env: { ...config.env, ACP_FAKE_STDERR_URL: url, ACP_FAKE_STDERR_HANG: "1" } },
        { folder, prompt: "hi" },
      ),
    ).rejects.toThrow("a Google sign-in is needed");
  });

  it("fails when the configured command is not installed", async () => {
    const folder = await mkdtemp(join(tmpdir(), "classify-acp-folder-"));
    dirs.push(folder);
    await expect(
      startAcpWorker({ name: "grok", label: "Grok Build", command: [join(folder, "missing-agent")] }, { folder, prompt: "hi" }),
    ).rejects.toThrow();
  });
});

const OPT_IN = process.env["CLASSIFY_ACP_ENGINE_TEST_COMMAND"];

describe.skipIf(OPT_IN === undefined || OPT_IN.length === 0)("acp engine against an installed CLI", () => {
  it("starts, steers, and stops a real agent CLI", async () => {
    const folder = await mkdtemp(join(tmpdir(), "classify-acp-optin-"));
    dirs.push(folder);
    const command = (OPT_IN ?? "").split(" ").filter((part) => part.length > 0);
    const worker = await started(startAcpWorker({ name: "installed", label: "Installed ACP CLI", command }, { folder, prompt: "Reply with the word ready." }));
    await worker.first;
    expect(worker.rows.length).toBeGreaterThan(0);
    await worker.steer("Reply with the word again.");
    await worker.stop();
    await worker.exited;
  });
});
