import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { tempDatabaseFile } from "../db/temp-database.test-util.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { Keychain } from "../secrets/keychain.js";
import { systemPath } from "../test/system-path.test-util.js";
import type { GpuProbe, GpuInfo } from "./gpu.js";
import type { Pinned } from "./pinned.js";
import type { SttEngine } from "./registry.js";
import { createVoice } from "./sessions.js";
import { EXTERNAL_SECRET, NOTICE_SETTING, SONIOX_SECRET } from "./settings.js";
import { writeCanoraStub, writeGpuStub, writeNanoStub } from "./voice-stubs.test-util.js";

const VOICE_METHODS = [
  "voice.status",
  "voice.stt.open",
  "voice.stt.push",
  "voice.stt.close",
  "voice.stt.cancel",
  "voice.tts.open",
  "voice.tts.read",
  "voice.tts.cancel",
  "voice.gpu.set",
  "voice.external.set",
  "voice.install",
  "voice.tts.voice.set",
] as const;

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const databases: DatabaseSync[] = [];
const servers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const close of servers.splice(0)) await close();
  for (const db of databases.splice(0)) db.close();
  removeTempHomes();
});

function fakeKeychain(): Keychain {
  let stored: Buffer | null = null;
  return {
    get: () => Promise.resolve(stored),
    set: (key) => {
      stored = Buffer.from(key);
      return Promise.resolve();
    },
  };
}

interface World {
  readonly daemon: RunningDaemon;
  readonly dataDir: string;
  readonly home: string;
}

interface ServeOptions {
  readonly voiceFiles?: readonly Pinned[];
  readonly voiceGpuFiles?: readonly Pinned[];
  readonly voiceGpuPrepare?: () => Promise<void>;
  readonly gpu?: GpuProbe;
  readonly home?: { readonly home: string; readonly dataDir: string };
  readonly keychain?: Keychain;
}

async function serve(options: ServeOptions = {}): Promise<World> {
  const { home, dataDir } = options.home ?? tempHome();
  const bin = join(home, "bin");
  writeNanoStub(bin);
  writeCanoraStub(bin);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "darwin",
    keychain: options.keychain ?? fakeKeychain(),
    env: {},
    runEnv: { HOME: home, PATH: systemPath() },
    voiceFiles: options.voiceFiles ?? [],
    voiceWorker: join(bin, "nano-stub.mjs"),
    voiceTtsWorker: join(bin, "canora-stub.mjs"),
    voiceGpuWorker: writeGpuStub(bin),
    ...(options.voiceGpuFiles === undefined ? {} : { voiceGpuFiles: options.voiceGpuFiles }),
    ...(options.voiceGpuPrepare === undefined ? {} : { voiceGpuPrepare: options.voiceGpuPrepare }),
    ...(options.gpu === undefined ? {} : { gpu: options.gpu }),
    stderr: () => undefined,
  });
  running.push(daemon);
  return { daemon, dataDir, home };
}

async function connectApp(daemon: RunningDaemon): Promise<TestClient> {
  const issued = await callMethod(daemon.socketPath, "device.add", { name: "test-box", kind: "client", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  return client;
}

function speech(bytes: number): Buffer {
  const audio = Buffer.alloc(bytes);
  for (let i = 0; i + 1 < bytes; i += 2) {
    audio.writeInt16LE(Math.round(Math.sin(i / 20) * 0.2 * 32767), i);
  }
  return audio;
}

async function transcribe(app: TestClient, bytes = 3_200): Promise<unknown> {
  const frame = await app.call("voice.stt.open", { language: null });
  if (!frame.ok) return frame;
  const { session } = frame.result as { session: string };
  await app.call("voice.stt.push", { session, audio: speech(bytes).toString("base64") });
  return app.call("voice.stt.close", { session });
}

interface Seen {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

async function listen(handle: (path: string, body: Buffer, response: import("node:http").ServerResponse) => void): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = createHttpServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const body = Buffer.concat(parts);
      seen.push({ path: request.url ?? "", headers: request.headers, body: body.toString("latin1") });
      handle(request.url ?? "", body, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  servers.push(close);
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, seen, close };
}

function fakeExternal(): ReturnType<typeof listen> {
  return listen((path, _body, response) => {
    if (path === "/v1/models") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "tts-1" }, { id: "whisper-1" }] }));
    } else if (path === "/v1/audio/transcriptions") {
      response.setHeader("content-type", "text/event-stream");
      response.end('data: {"type":"transcript.text.delta","delta":"안녕"}\n\ndata: {"type":"transcript.text.done","text":"안녕하세요"}\n\n');
    } else if (path === "/v1/audio/speech") {
      response.end(Buffer.alloc(480, 1));
    } else {
      response.writeHead(404).end("{}");
    }
  });
}

describe("built-in voice on Classify Server", () => {
  it("lists the voice methods and transcribes with the built-in engine in a resident child process", async () => {
    const { daemon, home } = await serve();
    const answer = await callMethod(daemon.socketPath, "app.version", { version: "0.1.0", minServer: "0.1.0" });
    expect(answer.features).toEqual(expect.arrayContaining([...VOICE_METHODS]));
    expect(answer.features).not.toContain("voice.api.set");

    const app = await connectApp(daemon);
    expect(await app.call("voice.status", {})).toEqual({
      ok: true,
      id: expect.any(Number) as number,
      result: {
        stt: [
          { engine: "external", backend: "external", remote: true, ready: false, reason: "not_chosen" },
          { engine: "cohere-nano", backend: "builtin", remote: false, ready: true, reason: null },
        ],
        tts: [
          { engine: "external", backend: "external", remote: true, ready: false, reason: "not_chosen" },
          { engine: "gpu-tts", backend: "builtin", remote: false, ready: false, reason: "no_gpu" },
          { engine: "canora-korean", backend: "builtin", remote: false, ready: true, reason: null },
        ],
        gpuServer: null,
        builtin: { phase: "installed" },
        external: null,
        ttsVoice: "seoyeon",
        gpu: {
          available: false,
          name: null,
          state: { phase: "unsupported", error: "GPU text-to-speech is not supported on this platform." },
        },
        duplex: {
          phase: "unsupported",
          error: "Duplex call mode is not supported on this platform.",
        },
      },
    });
    expect(await transcribe(app, 64_000)).toMatchObject({ ok: true, result: { text: "Heard 64000 bytes.", engine: "cohere-nano" } });
    expect(await transcribe(app, 32_000)).toMatchObject({ ok: true, result: { text: "Heard 32000 bytes.", engine: "cohere-nano" } });
    const started = readFileSync(join(home, "bin", "started"), "utf8").trim().split("\n");
    expect(started).toHaveLength(1);
    expect(JSON.parse(started[0] ?? "{}")).toMatchObject({ model: expect.stringMatching(/voice\/cohere-nano$/) as string });
  });

  it("reads a reply aloud sentence by sentence in the chosen built-in voice", async () => {
    const { daemon, home } = await serve();
    const app = await connectApp(daemon);
    const read = async (text: string): Promise<unknown[]> => {
      const opened = await app.call("voice.tts.open", { text });
      if (!opened.ok) throw new Error(opened.error.message);
      const { session } = opened.result as { session: string };
      const pieces: unknown[] = [];
      for (;;) {
        const piece = await app.call("voice.tts.read", { session });
        pieces.push(piece);
        if (!piece.ok || (piece.result as { done: boolean }).done) return pieces;
      }
    };
    const asked = (): { ids: number[]; voice: string }[] =>
      readFileSync(join(home, "bin", "canora-asked"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { ids: number[]; voice: string });

    expect(await read("안녕하세요.\n\n```sh\nrm -rf /\n```\n좋은 아침입니다.")).toEqual([
      expect.objectContaining({ ok: true, result: expect.objectContaining({ rate: 24_000, done: false }) as unknown }),
      expect.objectContaining({ ok: true, result: expect.objectContaining({ rate: 24_000, done: true }) as unknown }),
    ]);
    expect(asked().map((request) => request.voice)).toEqual(["seoyeon", "seoyeon"]);

    expect(await app.call("voice.tts.voice.set", { voice: "minjun" })).toMatchObject({ ok: true, result: { ttsVoice: "minjun" } });
    await read("안녕하세요.");
    expect(asked().at(-1)?.voice).toBe("minjun");
    expect(await app.call("voice.tts.voice.set", { voice: "alloy" })).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(await app.call("voice.status", {})).toMatchObject({ ok: true, result: { ttsVoice: "minjun" } });
    const started = readFileSync(join(home, "bin", "canora-started"), "utf8").trim().split("\n");
    expect(started).toHaveLength(1);
    expect(JSON.parse(started[0] ?? "{}")).toMatchObject({ model: expect.stringMatching(/voice\/canora-korean$/) as string });
  });

  it("installs the pinned files from Settings, with progress, and then transcribes", async () => {
    const body = Buffer.from("model bytes");
    const files = await listen((_path, _body, response) => {
      response.end(body);
    });
    const pinned: Pinned[] = ["encoder.int8.onnx", "vocab.txt"].map((name) => ({
      name,
      url: `${files.url}/${name}`,
      bytes: body.length,
      digest: { algorithm: "sha256", hex: createHash("sha256").update(body).digest("hex") },
      to: `cohere-nano/${name}`,
    }));
    const { daemon, dataDir } = await serve({ voiceFiles: pinned });
    const app = await connectApp(daemon);
    expect(await app.call("voice.status", {})).toMatchObject({
      ok: true,
      result: { stt: [{ engine: "external" }, { engine: "cohere-nano", ready: false, reason: "not_installed" }], builtin: { phase: "missing" } },
    });
    expect(await app.call("voice.stt.open", { language: null })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await app.call("voice.install", {})).toMatchObject({ ok: true, result: { builtin: { phase: "installing" } } });
    await expect
      .poll(async () => ((await app.call("voice.status", {})) as { result?: { builtin?: { phase?: string } } }).result?.builtin?.phase)
      .toBe("installed");
    expect(readFileSync(join(dataDir, "voice", "cohere-nano", "vocab.txt"), "utf8")).toBe("model bytes");
    expect(await transcribe(app)).toMatchObject({ ok: true, result: { engine: "cohere-nano" } });
  });
});

describe("GPU text-to-speech on Classify Server", () => {
  it("installs the GPU pack on a GPU machine, reads aloud with gpu-tts, and falls back to Canora on a failed sentence", async () => {
    const body = Buffer.from("gpu model bytes");
    const files = await listen((_path, _body, response) => {
      response.end(body);
    });
    const gpuFiles: Pinned[] = ["model.safetensors"].map((name) => ({
      name,
      url: `${files.url}/${name}`,
      bytes: body.length,
      digest: { algorithm: "sha256", hex: createHash("sha256").update(body).digest("hex") },
      to: `gpu-tts/${name}`,
    }));
    let prepared = 0;
    const region: GpuInfo = { available: true, name: "Test GPU", index: 0 };
    const { daemon, dataDir, home } = await serve({
      gpu: () => Promise.resolve(region),
      voiceGpuFiles: gpuFiles,
      voiceGpuPrepare: () => {
        prepared += 1;
        return Promise.resolve();
      },
    });
    const app = await connectApp(daemon);
    const read = async (text: string): Promise<unknown[]> => {
      const opened = await app.call("voice.tts.open", { text });
      if (!opened.ok) throw new Error(opened.error.message);
      const { session } = opened.result as { session: string };
      const pieces: unknown[] = [];
      for (;;) {
        const piece = await app.call("voice.tts.read", { session });
        pieces.push(piece);
        if (!piece.ok || (piece.result as { done: boolean }).done) return pieces;
      }
    };

    expect(await app.call("voice.status", {})).toMatchObject({
      ok: true,
      result: {
        tts: [
          { engine: "external", ready: false, reason: "not_chosen" },
          { engine: "gpu-tts", backend: "builtin", remote: false, ready: false, reason: "not_installed" },
          { engine: "canora-korean", ready: true },
        ],
        gpu: { available: true, name: "Test GPU", state: { phase: "missing" } },
      },
    });
    expect(await app.call("voice.install", { target: "gpu-tts" })).toMatchObject({
      ok: true,
      result: { gpu: { available: true, name: "Test GPU", state: { phase: "installing" } } },
    });
    await expect
      .poll(async () => ((await app.call("voice.status", {})) as { result?: { gpu?: { state?: { phase?: string } } } }).result?.gpu?.state?.phase)
      .toBe("installed");
    expect(prepared).toBe(1);
    expect(readFileSync(join(dataDir, "voice", "gpu-tts", "model.safetensors"), "utf8")).toBe("gpu model bytes");
    expect(await app.call("voice.status", {})).toMatchObject({
      ok: true,
      result: { tts: [{ engine: "external" }, { engine: "gpu-tts", ready: true, reason: null }, { engine: "canora-korean", ready: true }] },
    });

    expect(await read("안녕하세요.")).toEqual([
      expect.objectContaining({ ok: true, result: expect.objectContaining({ rate: 24_000, done: true }) as unknown }),
    ]);
    await read("Hello there.");
    const asked = readFileSync(join(home, "bin", "gpu-asked"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { language: string; text: string });
    expect(asked.map((request) => request.language)).toEqual(["korean", "english"]);

    await read("fail this sentence.");
    const canora = readFileSync(join(home, "bin", "canora-asked"), "utf8").trim().split("\n");
    expect(canora.length).toBeGreaterThan(0);
  });

  it("answers unsupported and keeps Canora ready when an install targets a machine without a GPU", async () => {
    const { daemon } = await serve({ gpu: () => Promise.resolve({ available: false, name: null, index: null }), voiceGpuFiles: [] });
    const app = await connectApp(daemon);
    expect(await app.call("voice.install", { target: "gpu-tts" })).toMatchObject({
      ok: true,
      result: {
        tts: [
          { engine: "external" },
          { engine: "gpu-tts", ready: false, reason: "no_gpu" },
          { engine: "canora-korean", ready: true, reason: null },
        ],
        gpu: {
          available: false,
          name: null,
          state: { phase: "unsupported", error: "No supported NVIDIA GPU was found on this machine." },
        },
      },
    });
  });
});

describe("an external server for voice", () => {
  it("sends nothing before the address is saved, sends the key, and falls back to built-in when it is down", async () => {
    const external = await fakeExternal();
    const { daemon } = await serve();
    const app = await connectApp(daemon);
    const oldApp = await connectApp(daemon);
    await oldApp.call("features.report", { events: ["message"] });

    expect(await transcribe(app)).toMatchObject({ ok: true, result: { engine: "cohere-nano" } });
    expect(external.seen).toEqual([]);

    expect(await app.call("voice.external.set", { url: external.url, apiKey: "test-key-0001" })).toMatchObject({
      ok: true,
      result: {
        stt: [
          { engine: "external", backend: "external", remote: true, ready: true, reason: null },
          { engine: "cohere-nano", ready: true },
        ],
        tts: [
          { engine: "external", ready: true },
          { engine: "gpu-tts", ready: false, reason: "no_gpu" },
          { engine: "canora-korean", ready: true },
        ],
        gpuServer: external.url,
        external: { url: external.url, keySaved: true },
      },
    });
    expect(await daemon.secrets.get(EXTERNAL_SECRET)).toBe(JSON.stringify({ url: external.url, apiKey: "test-key-0001" }));

    expect(await transcribe(app)).toMatchObject({ ok: true, result: { text: "안녕하세요", engine: "external" } });
    const upload = external.seen.find((request) => request.path === "/v1/audio/transcriptions");
    expect(upload?.headers.authorization).toBe("Bearer test-key-0001");
    expect(upload?.body).toContain('name="model"\r\n\r\nwhisper-1');
    expect(upload?.body).toContain('filename="speech.wav"');
    expect(app.events.some((event) => event.event === "voice.stt.partial")).toBe(true);
    expect(await transcribe(oldApp)).toMatchObject({ ok: true, result: { engine: "external" } });
    expect(oldApp.events.some((event) => event.event === "voice.stt.partial")).toBe(false);

    const speech = await app.call("voice.tts.open", { text: "Hello." });
    if (!speech.ok) throw new Error(speech.error.message);
    expect(await app.call("voice.tts.read", { session: (speech.result as { session: string }).session })).toMatchObject({
      ok: true,
      result: { rate: 24_000, done: true },
    });
    expect(JSON.parse(external.seen.find((request) => request.path === "/v1/audio/speech")?.body ?? "{}")).toMatchObject({
      model: "tts-1",
      input: "Hello.",
      voice: "alloy",
    });

    await external.close();
    expect(await transcribe(app)).toMatchObject({ ok: true, result: { engine: "cohere-nano" } });

    expect(await app.call("voice.external.set", { url: null })).toMatchObject({
      ok: true,
      result: { stt: [{ engine: "external", ready: false, reason: "not_chosen" }, { engine: "cohere-nano" }], external: null, gpuServer: null },
    });
    expect(await daemon.secrets.get(EXTERNAL_SECRET)).toBeNull();
  });

  it("keeps an older app's GPU server address working as the external address, without the key of another address", async () => {
    const external = await fakeExternal();
    const { daemon } = await serve();
    const app = await connectApp(daemon);
    await app.call("voice.external.set", { url: "http://gpu-box.example.com:8000", apiKey: "test-key-0002" });
    expect(await app.call("voice.gpu.set", { url: external.url })).toMatchObject({
      ok: true,
      result: { gpuServer: external.url, external: { url: external.url, keySaved: false } },
    });
    expect(await transcribe(app)).toMatchObject({ ok: true, result: { engine: "external" } });
    expect(external.seen.every((request) => request.headers.authorization === undefined)).toBe(true);
  });
});

describe("voice settings from older versions", () => {
  it("drops a saved Soniox key and tells the app once", async () => {
    const at = tempHome();
    const keychain = fakeKeychain();
    const first = await serve({ home: at, keychain });
    await first.daemon.secrets.put(SONIOX_SECRET, "test-soniox-key-0042");
    await first.daemon.close();
    running.splice(running.indexOf(first.daemon), 1);
    const db = new DatabaseSync(join(at.dataDir, "maru.db"));
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(NOTICE_SETTING, JSON.stringify("soniox_removed"));
    db.close();

    const { daemon } = await serve({ home: at, keychain });
    await expect.poll(() => daemon.secrets.get(SONIOX_SECRET)).toBeNull();
    const app = await connectApp(daemon);
    expect(await app.call("voice.status", {})).toMatchObject({ ok: true, result: { notice: "soniox_removed" } });
    const again = await app.call("voice.status", {});
    expect(again.ok && "notice" in again.result).toBe(false);
  });
});

describe("voice callers", () => {
  function services(engine: SttEngine): Services {
    const db = openDatabase(tempDatabaseFile());
    databases.push(db);
    migrate(db);
    return { db, move: { assertAllows: () => undefined }, voice: createVoice({ stt: [engine] }) } as unknown as Services;
  }

  it("refuses a bot everywhere and the local CLI on live voice sessions", async () => {
    let checks = 0;
    const engine: SttEngine = {
      id: "cohere-nano",
      backend: "builtin",
      remote: false,
      check: () => {
        checks += 1;
        return Promise.resolve({ ready: true });
      },
      stream: () => {
        throw new Error("no audio expected");
      },
    };
    const live = services(engine);
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: "c", turnId: "t", orchestrator: true };
    const params = {
      "voice.status": {},
      "voice.stt.open": { language: null },
      "voice.stt.push": { session: "stt-1", audio: "AAA=" },
      "voice.stt.close": { session: "stt-1" },
      "voice.stt.cancel": { session: "stt-1" },
      "voice.tts.open": { text: "Hello." },
      "voice.tts.read": { session: "tts-1" },
      "voice.tts.cancel": { session: "tts-1" },
      "voice.gpu.set": { url: "http://gpu-box:8000" },
      "voice.external.set": { url: "http://gpu-box:8000", apiKey: "test-key-0001" },
      "voice.install": {},
      "voice.tts.voice.set": { voice: "minjun" },
    } as const;
    for (const method of VOICE_METHODS) {
      const frame = await dispatch(live, bot, { id: 1, method, params: params[method] } as Parameters<typeof dispatch>[2]);
      expect(frame, `bot ${method}`).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    for (const method of ["voice.stt.open", "voice.stt.push", "voice.stt.close", "voice.stt.cancel", "voice.tts.open", "voice.tts.read", "voice.tts.cancel"] as const) {
      const frame = await dispatch(live, { kind: "local" }, { id: 1, method, params: params[method] } as Parameters<typeof dispatch>[2]);
      expect(frame, `local ${method}`).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(checks).toBe(0);
  });
});
