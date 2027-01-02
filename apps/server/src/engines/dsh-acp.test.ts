import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startAcpWorker, type AcpEngineConfig, type AcpWorker } from "./acp.js";
import { FAKE_DSH_AGENT } from "./dsh-fake.test-util.js";

const dirs: string[] = [];
const workers: AcpWorker[] = [];

afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): {
  readonly folder: string;
  readonly marks: string;
  readonly config: AcpEngineConfig;
  readonly env: NodeJS.ProcessEnv;
} {
  const folder = mkdtempSync(join(tmpdir(), "classify-dsh-folder-"));
  const marks = mkdtempSync(join(tmpdir(), "classify-dsh-marks-"));
  dirs.push(folder, marks);
  const script = join(folder, "fake-dsh-agent.mjs");
  writeFileSync(script, FAKE_DSH_AGENT, "utf8");
  return {
    folder,
    marks,
    config: {
      name: "dsh",
      label: "DeepSeek Harness",
      command: [process.execPath, script],
      modelOption: true,
    },
    env: {
      ACP_FAKE_MARK: marks,
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test,deepseek-v4-eco",
      DSH_FAKE_EFFORTS: "low,high",
    },
  };
}

function started(worker: Promise<AcpWorker>): Promise<AcpWorker> {
  return worker.then((value) => {
    workers.push(value);
    return value;
  });
}

function lines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0) : [];
}

describe("DeepSeek Harness grouped model options over ACP", () => {
  it("selects the account provider group, sets reasoning_effort separately, and keeps the model name", async () => {
    const { folder, marks, config, env } = fixture();
    const worker = await started(
      startAcpWorker(config, {
        folder,
        prompt: "TOOL please",
        model: "deepseek-v4-test",
        effort: "high",
        modelProvider: "classify-acct-key",
        env,
      }),
    );
    const turn = await worker.first;
    expect(turn.stopReason).toBe("end_turn");
    expect(worker.model).toBe("deepseek-v4-test");
    expect(worker.sessionId).toMatch(/^dsh-session-1-\d+$/);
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
    expect(lines(join(marks, "config-options"))).toEqual([
      `model=${JSON.stringify(["classify-acct-key", "deepseek-v4-test"])}`,
      "reasoning_effort=high",
    ]);
    expect(lines(join(marks, "methods"))).not.toContain("session/set_model");
  });

  it("maps an offered effort through the ladder and answers DSH permission prompts", async () => {
    const { folder, marks, config, env } = fixture();
    const worker = await started(
      startAcpWorker(config, {
        folder,
        prompt: "PERMISSION to edit",
        model: "deepseek-v4-eco",
        effort: "medium",
        modelProvider: "classify-acct-key",
        env,
      }),
    );
    expect((await worker.first).stopReason).toBe("end_turn");
    expect(lines(join(marks, "config-options"))).toEqual([
      `model=${JSON.stringify(["classify-acct-key", "deepseek-v4-eco"])}`,
      "reasoning_effort=low",
    ]);
    expect(readFileSync(join(marks, "permission"), "utf8")).toBe("allow-once");
  });

  it("fails with the offered levels when the requested effort cannot be mapped or is not advertised", async () => {
    const first = fixture();
    await expect(
      startAcpWorker(first.config, {
        folder: first.folder,
        prompt: "hello",
        model: "deepseek-v4-test",
        effort: "high",
        modelProvider: "classify-acct-key",
        env: { ...first.env, DSH_FAKE_EFFORTS: "minimal" },
      }),
    ).rejects.toThrow("has no reasoning effort high for deepseek-v4-test. It offers: minimal.");
    const second = fixture();
    await expect(
      startAcpWorker(second.config, {
        folder: second.folder,
        prompt: "hello",
        model: "deepseek-v4-test",
        effort: "high",
        modelProvider: "classify-acct-key",
        env: { ...second.env, DSH_FAKE_NO_REASONING: "1" },
      }),
    ).rejects.toThrow("has no reasoning effort high for deepseek-v4-test. It offers: none.");
  });

  it("cancels a running prompt through session/cancel", async () => {
    const { folder, marks, config, env } = fixture();
    const worker = await started(
      startAcpWorker(config, {
        folder,
        prompt: "SLOW",
        model: "deepseek-v4-test",
        modelProvider: "classify-acct-key",
        env,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await worker.stop();
    await worker.exited;
    expect(readFileSync(join(marks, "cancel"), "utf8")).toBe("cancel");
  });
});
