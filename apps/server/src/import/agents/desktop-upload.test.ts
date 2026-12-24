import { sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EventFrame, MethodName, Params, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../../cli/client.js";
import { run } from "../../cli/run.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { newKey, pairOver, type TestKey } from "../../protocol/test-client.test-util.js";
import { systemPath } from "../../test/system-path.test-util.js";
import { keptUploadPath } from "./upload.js";

const SESSION = "00000000-0000-4000-8000-000000000002";
const USER = "Fix the failing build";
const ASSISTANT = "The build passes now.";
const USER_AT = "2026-01-02T03:04:06.000Z";
const CALL_AT = "2026-01-02T03:04:07.000Z";
const ASSIST_AT = "2026-01-02T03:04:08.000Z";

const running: RunningDaemon[] = [];
let daemon: RunningDaemon;
let dataDir = "";
let home = "";
let device: { id: string; key: TestKey };
let runComputerImport: RunComputerImport;
let computerRoot: ComputerRoot;

beforeAll(async () => {
  const desktop = await loadDesktop();
  runComputerImport = desktop.runComputerImport;
  computerRoot = desktop.computerRoot;
  const dirs = tempHome();
  dataDir = dirs.dataDir;
  home = dirs.home;
  daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    runEnv: { HOME: home, PATH: systemPath(), LANG: "C" },
  });
  running.push(daemon);
  await callMethod(daemon.socketPath, "bot.create", { id: "bot-test", name: "Test Bot" }, 30_000);
  device = await pairedDevice(daemon, dataDir, home);
});

afterAll(async () => {
  for (const started of running.splice(0)) await started.close();
  removeTempHomes();
});

describe("desktop upload names", () => {
  it("keeps a bundle zip and an export file, and nothing else extra", () => {
    expect(keptUploadPath("bundle.zip")).toBe(true);
    expect(keptUploadPath("export/grok-bot-export-demo.json")).toBe(true);
    expect(keptUploadPath("secrets.json")).toBe(false);
    expect(keptUploadPath("export/notes.txt")).toBe(false);
    expect(keptUploadPath("export/nested/grok-bot-export-demo.json")).toBe(false);
  });
});

describe("import from this computer", () => {
  it("imports a synthetic Codex home and the worker transcript matches the fixture", async () => {
    const codexRoot = join(home, "synthetic-codex");
    writeRollout(codexRoot);
    const env = { HOME: home, PATH: systemPath(), CODEX_HOME: codexRoot, LANG: "C" };
    expect(await computerRoot("codex", env, home, "linux")).toBe(codexRoot);

    const result = await runComputerImport(computerDeps(env), {
      source: "codex",
      place: { kind: "computer" },
      bot: "bot-test",
      exportPath: null,
      bundlePath: null,
      dataPath: null,
      dryRun: false,
    }, () => undefined);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const listed = await callMethod(daemon.socketPath, "worker.list", { bot: "bot-test" }, 30_000);
    const worker = listed.workers.find((item) => item.prompt === USER);
    expect(worker?.transcript).toEqual(expect.any(String));
    const transcript = worker?.transcript;
    if (transcript == null) throw new Error("imported worker has no transcript");
    const read = await callMethod(daemon.socketPath, "conversation.read", { conversation: transcript }, 30_000);
    const rows = read.messages.map((message) => {
      if (message.kind === "user" || message.kind === "assistant") return { kind: message.kind, text: message.text };
      if (message.kind === "step") return { kind: message.kind, tool: message.tool, summary: message.summary };
      return { kind: message.kind };
    });
    expect(rows).toEqual([
      { kind: "user", text: USER },
      { kind: "step", tool: "exec_command", summary: '{"cmd":"npm test"}' },
      { kind: "assistant", text: ASSISTANT },
    ]);
  });

  it("uploads a Grok Bot bundle with the ticket and imports that bot", async () => {
    const dir = join(home, "synthetic-grok");
    mkdirSync(dir, { recursive: true });
    const bundle = join(dir, "classify-from-grok-bot.zip");
    writeFileSync(
      bundle,
      zip([
        {
          name: "classify-export.json",
          data: Buffer.from(
            JSON.stringify({
              kind: "classify-export",
              version: 1,
              from: "grok-bot",
              createdAt: "2026-01-02T03:04:05Z",
              bots: [{ key: "research", name: "Research" }],
            }),
          ),
        },
      ]),
    );
    const exportDir = join(dir, "chosen-export");
    mkdirSync(exportDir, { recursive: true });
    writeFileSync(join(exportDir, "grok-bot-export-demo.json"), "{}\n");
    const env = { HOME: home, PATH: systemPath(), LANG: "C" };

    const result = await runComputerImport(computerDeps(env), {
      source: "grok-bot",
      place: { kind: "computer" },
      bot: null,
      exportPath: exportDir,
      bundlePath: bundle,
      dataPath: null,
      dryRun: false,
    }, () => undefined);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report).toContain("| bots | 1 | 1 |");
    expect(result.done).toBe(true);
  });
});

type ImportSource = "claude-code" | "codex" | "grok-bot";

type ImportRunRequest = {
  readonly source: ImportSource;
  readonly place: { readonly kind: "computer" } | { readonly kind: "device"; readonly id: string };
  readonly bot: string | null;
  readonly exportPath: string | null;
  readonly bundlePath: string | null;
  readonly dataPath: string | null;
  readonly dryRun: boolean;
};

type ImportRunResult =
  | { readonly ok: true; readonly report: string; readonly folder: string; readonly done: boolean }
  | { readonly ok: false; readonly conflict: true }
  | { readonly ok: false; readonly error: string };

type ComputerImportDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>;
  onEvent(listener: (frame: EventFrame) => void): () => void;
  target(): { url: string; device: string } | null;
  sign(text: string): string;
  headers(url: string): Record<string, string> | undefined;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  now?: () => number;
};

type RunComputerImport = (
  deps: ComputerImportDeps,
  request: ImportRunRequest,
  onProgress: (line: string) => void,
) => Promise<ImportRunResult>;

type ComputerRoot = (
  source: ImportSource,
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
) => Promise<string | null>;

function desktopHref(fileName: string): string {
  return new URL(`../../../../desktop/src/main/import/${fileName}`, import.meta.url).href;
}

async function loadDesktop(): Promise<{ runComputerImport: RunComputerImport; computerRoot: ComputerRoot }> {
  const uploaded = (await import(desktopHref("upload.ts"))) as { runComputerImport: RunComputerImport };
  const rooted = (await import(desktopHref("roots.ts"))) as { computerRoot: ComputerRoot };
  return { runComputerImport: uploaded.runComputerImport, computerRoot: rooted.computerRoot };
}

function computerDeps(env: NodeJS.ProcessEnv): ComputerImportDeps {
  return {
    call: (method, params) => callMethod(daemon.socketPath, method, params, 30_000),
    onEvent: () => () => undefined,
    target: () => ({ url: `ws://127.0.0.1:${String(daemon.port)}`, device: device.id }),
    sign: (text) => sign(null, Buffer.from(text, "utf8"), device.key.privateKey).toString("base64url"),
    headers: () => undefined,
    env,
    home,
    platform: "linux",
  };
}

async function pairedDevice(
  runningDaemon: RunningDaemon,
  daemonData: string,
  daemonHome: string,
): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", "Test laptop"], { env: { MARU_HOME: daemonData }, home: daemonHome });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error("pairing did not print a code");
  const key = newKey();
  const response = await pairOver(runningDaemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

function writeRollout(root: string): void {
  const relativePath = `sessions/2026/01/02/rollout-2026-01-02T03-04-05-${SESSION}.jsonl`;
  const lines = [
    sessionMeta(SESSION, "/home/test/demo", "2026-01-02T03:04:05.000Z"),
    codexMessage("user", USER, USER_AT),
    functionCall(CALL_AT),
    codexMessage("assistant", ASSISTANT, ASSIST_AT),
  ];
  writeText(root, relativePath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
}

function sessionMeta(id: string, cwd: string, timestamp: string): unknown {
  return {
    timestamp,
    type: "session_meta",
    ordinal: 0,
    payload: { id, timestamp, cwd, originator: "Codex CLI", cli_version: "0.16.0" },
  };
}

function codexMessage(role: string, body: string, timestamp: string): unknown {
  const block = role === "assistant" ? "output_text" : "input_text";
  return {
    timestamp,
    type: "response_item",
    payload: { type: "message", role, content: [{ type: block, text: body }] },
  };
}

function functionCall(timestamp: string): unknown {
  return {
    timestamp,
    type: "response_item",
    payload: {
      type: "function_call",
      name: "exec_command",
      arguments: '{"cmd":"npm test"}',
      call_id: "call-1",
    },
  };
}

function writeText(root: string, relativePath: string, body: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, body);
}

function zip(parts: readonly { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, "utf8");
    const crc = crc32(part.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(part.data.length, 18);
    local.writeUInt32LE(part.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const chunk = Buffer.concat([local, name, part.data]);
    locals.push(chunk);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(part.data.length, 20);
    central.writeUInt32LE(part.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((0o100644 & 0xffff) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += chunk.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}
