import { getEventListeners } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cohereNano, prepareNano, type NanoEngine, type NanoOptions } from "./nano.js";
import { replay } from "./registry.js";
import { writeNanoStub } from "./voice-stubs.test-util.js";

const folders: string[] = [];
const engines: NanoEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

interface World {
  readonly engine: NanoEngine;
  readonly folder: string;
  started(): { pid: number; model: string; runtime: string; mmap: string | null }[];
}

function world(options: Partial<NanoOptions> = {}): World {
  const folder = mkdtempSync(join(tmpdir(), "classify-nano-test-"));
  folders.push(folder);
  const engine = cohereNano({ dataDir: join(folder, "data"), installed: () => Promise.resolve(true), worker: writeNanoStub(folder), ...options });
  engines.push(engine);
  return {
    engine,
    folder,
    started: () => {
      try {
        return readFileSync(join(folder, "started"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { pid: number; model: string; runtime: string; mmap: string | null });
      } catch {
        return [];
      }
    },
  };
}

async function heard(engine: NanoEngine, bytes: number, language: string | null = null, signal = new AbortController().signal): Promise<string> {
  let text = "";
  for await (const chunk of engine.stream(replay([new Uint8Array(bytes)]), { language, signal })) text += chunk.text;
  return text.trim();
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("built-in speech-to-text engine", () => {
  it("is not ready until the install finished", async () => {
    const { engine } = world({ installed: () => Promise.resolve(false) });
    await expect(engine.check()).resolves.toEqual({ ready: false, reason: "not_installed" });
  });

  it("keeps one resident child process with the model and runtime folders for every utterance", async () => {
    const at = world();
    expect(await heard(at.engine, 3_200)).toBe("Heard 3200 bytes.");
    expect(await heard(at.engine, 4_000, "en")).toBe("Heard 4000 bytes in en.");
    const started = at.started();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ model: join(at.folder, "data", "voice", "cohere-nano"), runtime: join(at.folder, "data", "voice", "runtime"), mmap: "1048576" });
    expect(at.engine.pid()).toBe(started[0]?.pid);
  });

  it("answers utterances in the order they came", async () => {
    const { engine } = world();
    const answers = await Promise.all([heard(engine, 100), heard(engine, 200), heard(engine, 300)]);
    expect(answers).toEqual(["Heard 100 bytes.", "Heard 200 bytes.", "Heard 300 bytes."]);
  });

  it("passes an engine error on and keeps the process", async () => {
    const at = world();
    await expect(heard(at.engine, 6)).rejects.toThrow("the built-in engine failed: bad audio");
    expect(await heard(at.engine, 12)).toBe("Heard 12 bytes.");
    expect(at.started()).toHaveLength(1);
  });

  it("starts a new process after a crash", async () => {
    const at = world();
    await expect(heard(at.engine, 8)).rejects.toThrow("the built-in engine stopped");
    expect(await heard(at.engine, 12)).toBe("Heard 12 bytes.");
    expect(at.started()).toHaveLength(2);
  });

  it("stops a process over the memory cap and starts a new one for the next utterance", async () => {
    let over = true;
    let measured = 0;
    const at = world({
      memoryCapBytes: 1_000,
      pollMs: 10,
      rss: (pid) => {
        measured = pid;
        return Promise.resolve(over ? 2_000 : 10);
      },
    });
    await expect(heard(at.engine, 10)).rejects.toThrow("used more than");
    const killed = measured;
    expect(killed).toBeGreaterThan(0);
    await expect.poll(() => alive(killed)).toBe(false);
    over = false;
    expect(await heard(at.engine, 12)).toBe("Heard 12 bytes.");
    expect(at.engine.pid()).not.toBe(killed);
  });

  it("stops a process that takes too long", async () => {
    const at = world({ baseTimeoutMs: 200 });
    const answer = heard(at.engine, 10);
    await expect.poll(() => at.started().length).toBe(1);
    const pid = at.engine.pid() ?? 0;
    await expect(answer).rejects.toThrow("took longer than");
    await expect.poll(() => alive(pid)).toBe(false);
  });

  it("unloads the model after it sat idle", async () => {
    const at = world({ idleMs: 50 });
    await heard(at.engine, 12);
    const pid = at.engine.pid() ?? 0;
    await expect.poll(() => alive(pid)).toBe(false);
    expect(at.engine.pid()).toBeNull();
    expect(await heard(at.engine, 14)).toBe("Heard 14 bytes.");
    expect(at.started()).toHaveLength(2);
  });

  it("leaves no abort listeners on a session signal after many utterances", async () => {
    const at = world();
    const abort = new AbortController();
    for (let i = 0; i < 12; i++) await heard(at.engine, 12, null, abort.signal);
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
  });

  it("gives up on a cancelled utterance without waiting for the process", async () => {
    const at = world();
    const abort = new AbortController();
    const hanging = heard(at.engine, 10, null, abort.signal);
    await expect.poll(() => at.started().length).toBe(1);
    abort.abort();
    await expect(hanging).rejects.toThrow("cancelled");
  });

  it("stops the process when Classify Server stops", async () => {
    const at = world();
    await heard(at.engine, 12);
    const pid = at.engine.pid() ?? 0;
    at.engine.stop();
    await expect.poll(() => alive(pid)).toBe(false);
  });

  it("warms on demand and keeps the worker until the lease is released", async () => {
    const at = world({ idleMs: 50 });
    const warm = at.engine.warm();
    await warm.ready;
    expect(at.started()).toHaveLength(1);
    const pid = at.engine.pid() ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(alive(pid)).toBe(true);
    warm.release();
    await expect.poll(() => alive(pid)).toBe(false);
  });

  it("starts a fresh worker when warmed after a stop", async () => {
    const at = world();
    const first = at.engine.warm();
    await first.ready;
    first.release();
    expect(at.started()).toHaveLength(1);
    at.engine.stop();
    const second = at.engine.warm();
    await second.ready;
    expect(at.started()).toHaveLength(2);
    second.release();
  });

  it("shares one warm worker between leases", async () => {
    const at = world({ idleMs: 50 });
    const first = at.engine.warm();
    await first.ready;
    const second = at.engine.warm();
    await second.ready;
    expect(at.started()).toHaveLength(1);
    const pid = at.engine.pid() ?? 0;
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(alive(pid)).toBe(true);
    second.release();
    await expect.poll(() => alive(pid)).toBe(false);
  });
});

describe("built-in speech-to-text prepare", () => {
  it("runs the worker's prepare step with the model and runtime folders", async () => {
    const folder = mkdtempSync(join(tmpdir(), "classify-nano-prepare-test-"));
    folders.push(folder);
    const script = join(folder, "prepare.mjs");
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./prepared", import.meta.url), process.argv.slice(2).join("|"));\n`,
    );
    await prepareNano({ dataDir: join(folder, "data"), worker: script });
    expect(readFileSync(join(folder, "prepared"), "utf8")).toBe(
      [join(folder, "data", "voice", "cohere-nano"), join(folder, "data", "voice", "runtime"), "prepare"].join("|"),
    );
  });
});
