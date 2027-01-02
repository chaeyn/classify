import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { duplexEngine } from "./duplex-engine.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "classify-duplex-worker-"));
  folders.push(path);
  return path;
}

function pythonWithNumpy(): string | null {
  const probe = spawnSync("python3", ["-c", "import sys; import numpy; print(sys.executable)"], { encoding: "utf8" });
  if (probe.status !== 0) return null;
  const path = probe.stdout.trim();
  return path.length > 0 ? path : null;
}

function pcm16k(samples: number): Uint8Array {
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) view.setInt16(index * 2, 1000, true);
  return bytes;
}

function writeStubHaru(sourceDir: string, torchStub = true): void {
  if (torchStub) {
    writeFileSync(join(sourceDir, "torch.py"), "class cuda:\n    @staticmethod\n    def is_available():\n        return False\n");
  }
  mkdirSync(join(sourceDir, "haru", "models"), { recursive: true });
  writeFileSync(join(sourceDir, "haru", "__init__.py"), "");
  writeFileSync(join(sourceDir, "haru", "models", "__init__.py"), "");
  writeFileSync(
    join(sourceDir, "haru", "models", "loaders.py"),
    "def load_model(path, device=None):\n    return {'path': path, 'device': device}\n",
  );
  writeFileSync(
    join(sourceDir, "haru", "session.py"),
    `import os
import numpy as np


class DuplexConfig:
    def __init__(self, **kwargs):
        self.max_frames = kwargs.get("max_frames", 27000)
        self.frame_samples = 3200


class Frame:
    def __init__(self, audio, text, done=False):
        self.audio = audio
        self.text = text
        self.done = done


class DuplexSession:
    frame_samples = 3200

    def __init__(self, model, system_prompt="", reference=None, config=None):
        self.model = model
        self.card = system_prompt
        self.config = config or DuplexConfig()
        target = os.environ.get("CLASSIFY_TEST_CARD_FILE")
        if target:
            with open(target, "w", encoding="utf-8") as handle:
                handle.write(system_prompt)

    def start(self):
        return Frame(np.zeros(3200, dtype=np.float32), "hello")

    def step(self, audio):
        if audio.shape[0] != 3200:
            raise RuntimeError("bad frame")
        return Frame(np.full(3200, 0.5, dtype=np.float32), "reply")
`,
  );
}

const python = pythonWithNumpy();

describe("duplex worker protocol", () => {
  it.skipIf(python === null)("speaks the JSON line protocol over the default engine command with stub haru and torch", async () => {
    const dir = folder();
    const root = join(dir, "voice");
    const runtime = join(root, "duplex-runtime");
    const sourceDir = join(root, "duplex", "src");
    const weightsDir = join(root, "duplex", "weights");
    mkdirSync(join(runtime, "venv", "bin"), { recursive: true });
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(weightsDir, { recursive: true });
    const wrapper = join(runtime, "venv", "bin", "python");
    writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(python)} "$@"\n`);
    chmodSync(wrapper, 0o755);
    writeStubHaru(sourceDir);
    const cardFile = join(dir, "card.txt");
    const engine = duplexEngine({ dataDir: dir, env: { CLASSIFY_TEST_CARD_FILE: cardFile } });
    const speech = await engine.start("Bot name: Stub", new AbortController().signal);
    const frames = await speech.push(pcm16k(32_000));
    expect(frames.length).toBeGreaterThan(1);
    expect(frames[0]?.text).toBe("hello");
    expect(frames[1]?.text).toBe("reply");
    expect(frames[1]?.audio.byteLength).toBe(6_400);
    const firstSample = new DataView(frames[1]?.audio.buffer ?? new ArrayBuffer(0), frames[1]?.audio.byteOffset ?? 0, 2).getInt16(0, true);
    expect(firstSample).toBeGreaterThan(16_000);
    expect(readFileSync(cardFile, "utf8")).toBe("Bot name: Stub");
    await speech.stop();
  });

  it.skipIf(python === null)("reports a worker error reply from the stub session through the engine", async () => {
    const dir = folder();
    const root = join(dir, "voice");
    const runtime = join(root, "duplex-runtime");
    const sourceDir = join(root, "duplex", "src");
    const weightsDir = join(root, "duplex", "weights");
    mkdirSync(join(runtime, "venv", "bin"), { recursive: true });
    mkdirSync(sourceDir, { recursive: true });
    mkdirSync(weightsDir, { recursive: true });
    const wrapper = join(runtime, "venv", "bin", "python");
    writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(python)} "$@"\n`);
    chmodSync(wrapper, 0o755);
    writeStubHaru(sourceDir);
    writeFileSync(
      join(sourceDir, "haru", "session.py"),
      `import numpy as np


class DuplexConfig:
    def __init__(self, **kwargs):
        self.max_frames = 27000
        self.frame_samples = 3200


class Frame:
    def __init__(self, audio, text, done=False):
        self.audio = audio
        self.text = text
        self.done = done


class DuplexSession:
    frame_samples = 3200

    def __init__(self, model, system_prompt="", reference=None, config=None):
        self.config = config or DuplexConfig()

    def start(self):
        return Frame(np.zeros(3200, dtype=np.float32), "hello")

    def step(self, audio):
        raise RuntimeError("stub step failed")
`,
    );
    const engine = duplexEngine({ dataDir: dir });
    const speech = await engine.start("card", new AbortController().signal);
    await expect(speech.push(pcm16k(32_000))).rejects.toThrow("stub step failed");
    await speech.stop().catch(() => undefined);
  });
});
