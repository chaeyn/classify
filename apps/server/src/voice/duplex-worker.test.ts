import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function pcm16k(samples: number, value = 1000): Uint8Array {
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) view.setInt16(index * 2, value, true);
  return bytes;
}

function stubDirs(): { dir: string; sourceDir: string; weightsDir: string } {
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
  return { dir, sourceDir, weightsDir };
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
    join(sourceDir, "haru", "audio.py"),
    `import os
import numpy as np


def load_audio(path, sample_rate=24000):
    target = os.environ.get("CLASSIFY_TEST_AUDIO_FILE")
    if target:
        with open(target, "w", encoding="utf-8") as handle:
            handle.write(str(path))
    return np.array([1.0, 2.0, 3.0], dtype=np.float32)


def prepare_reference(audio, max_seconds=180.0, sample_rate=24000):
    return np.array([float(audio[0]) + 10.0, float(audio[1]) + 20.0], dtype=np.float32)
`,
  );
  writeFileSync(
    join(sourceDir, "haru", "session.py"),
    `import json
import os
import numpy as np


class DuplexConfig:
    def __init__(self, **kwargs):
        self.max_frames = kwargs.get("max_frames", 27000)
        self.frame_samples = 3200
        self.codec_backend = kwargs.get("codec_backend", "torch")
        self.temperature = kwargs.get("temperature", 0.7)
        self.top_k = kwargs.get("top_k", 0)
        self.top_p = kwargs.get("top_p", 1.0)
        self.eop_bias = kwargs.get("eop_bias", 0.0)
        target = os.environ.get("CLASSIFY_TEST_CONFIG_FILE")
        if target:
            with open(target, "w", encoding="utf-8") as handle:
                json.dump(kwargs, handle)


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
        self.step_index = 0
        target = os.environ.get("CLASSIFY_TEST_CARD_FILE")
        if target:
            with open(target, "w", encoding="utf-8") as handle:
                handle.write(system_prompt)
        target = os.environ.get("CLASSIFY_TEST_REFERENCE_FILE")
        if target:
            with open(target, "w", encoding="utf-8") as handle:
                json.dump(
                    None if reference is None else [float(value) for value in reference],
                    handle,
                )

    def start(self):
        return Frame(np.zeros(3200, dtype=np.float32), "hello")

    def step(self, audio):
        if audio.shape[0] != 3200:
            raise RuntimeError("bad frame")
        self.step_index += 1
        target = os.environ.get("CLASSIFY_TEST_EOP_FILE")
        if target:
            with open(target, "a", encoding="utf-8") as handle:
                handle.write(json.dumps({"step": self.step_index, "eop_bias": self.config.eop_bias}) + "\\n")
        loud_from = int(os.environ.get("CLASSIFY_TEST_LOUD_FROM", "1"))
        if self.step_index >= loud_from:
            return Frame(np.full(3200, 0.5, dtype=np.float32), "reply")
        return Frame(np.zeros(3200, dtype=np.float32), "")
`,
  );
}

const python = pythonWithNumpy();

describe("duplex worker protocol", () => {
  it.skipIf(python === null)("speaks the JSON line protocol over the default engine command with stub haru and torch", async () => {
    const { dir } = stubDirs();
    const cardFile = join(dir, "card.txt");
    const audioFile = join(dir, "audio.txt");
    const referenceFile = join(dir, "reference.json");
    const configFile = join(dir, "config.json");
    const engine = duplexEngine({
      dataDir: dir,
      env: {
        CLASSIFY_TEST_CARD_FILE: cardFile,
        CLASSIFY_TEST_AUDIO_FILE: audioFile,
        CLASSIFY_TEST_REFERENCE_FILE: referenceFile,
        CLASSIFY_TEST_CONFIG_FILE: configFile,
      },
    });
    const speech = await engine.start("Bot name: Stub", new AbortController().signal);
    const frames = await speech.push(pcm16k(32_000));
    expect(frames.length).toBeGreaterThan(1);
    expect(frames[0]?.text).toBe("hello");
    expect(frames[1]?.text).toBe("reply");
    expect(frames[1]?.audio.byteLength).toBe(6_400);
    const firstSample = new DataView(frames[1]?.audio.buffer ?? new ArrayBuffer(0), frames[1]?.audio.byteOffset ?? 0, 2).getInt16(0, true);
    expect(firstSample).toBeGreaterThan(16_000);
    expect(readFileSync(cardFile, "utf8")).toBe("Bot name: Stub");
    expect(JSON.parse(readFileSync(configFile, "utf8"))).toEqual({
      codec_backend: "auto",
      temperature: 0.7,
      top_k: 25,
      top_p: 1.0,
      eop_bias: 0,
      max_frames: 27_000,
    });
    const referencePath = readFileSync(audioFile, "utf8");
    expect(referencePath.endsWith("duplex-reference.wav")).toBe(true);
    expect(existsSync(referencePath)).toBe(true);
    expect(JSON.parse(readFileSync(referenceFile, "utf8"))).toEqual([11, 22]);
    await speech.stop();
  });

  async function eopTrace(env: Record<string, string>, micFrames: readonly Uint8Array[]): Promise<number[]> {
    const { dir } = stubDirs();
    const eopFile = join(dir, "eop.jsonl");
    const engine = duplexEngine({ dataDir: dir, env: { ...env, CLASSIFY_TEST_EOP_FILE: eopFile } });
    const speech = await engine.start("card", new AbortController().signal);
    for (const frame of micFrames) await speech.push(frame);
    await speech.stop();
    return readFileSync(eopFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { eop_bias: number }).eop_bias);
  }

  it.skipIf(python === null)("raises eop_bias after three quiet microphone frames and resets it when the model speaks", async () => {
    const quiet = pcm16k(2134, 0);
    const voiced = pcm16k(2134, 1000);
    const eop = await eopTrace({ CLASSIFY_TEST_LOUD_FROM: "5" }, [quiet, voiced, quiet, quiet, quiet, quiet]);
    expect(eop).toEqual([0, 0, 0, 0, 0.6, 0]);
  });

  it.skipIf(python === null)("clears the eop boost on the next voiced microphone frame and boosts again after three quiet frames", async () => {
    const quiet = pcm16k(2134, 0);
    const voiced = pcm16k(2134, 1000);
    const eop = await eopTrace({ CLASSIFY_TEST_LOUD_FROM: "99" }, [quiet, voiced, quiet, quiet, quiet, voiced, quiet, quiet, quiet]);
    expect(eop).toEqual([0, 0, 0, 0, 0.6, 0, 0, 0, 0.6]);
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
