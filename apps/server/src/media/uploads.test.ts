import { request as httpRequest } from "node:http";
import { createHash, randomUUID, sign } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, readdir, stat, truncate, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  ATTACHMENT_MAX_BYTES,
  MEDIA_DEVICE_HEADER,
  MEDIA_DISK_RESERVE_BYTES,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_SIZE_HEADER,
  MEDIA_URL_TTL_SECONDS,
  mediaSignedText,
  mediaUploadPartPath,
  mediaUploadPath,
  type MediaSignedMethod,
} from "@chaeyn/classify-protocol";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, type TestKey } from "../protocol/test-client.test-util.js";
import type { StoredMessage } from "../conversations/messages.js";
import { buildPlanRequest } from "../providers/responses.js";
import { contextFor } from "../loop/context.js";
import { mediaByMessage, INLINE_IMAGE_MAX_BYTES } from "./attach.js";
import { mediaPath, type FreeBytes } from "./store.js";
import { createMediaUploads } from "./uploads.js";

const running: RunningDaemon[] = [];
const databases: DatabaseSync[] = [];

afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface Fixture {
  readonly daemon: RunningDaemon;
  readonly dataDir: string;
  readonly home: string;
  readonly device: Device;
}

interface Device {
  readonly id: string;
  readonly key: TestKey;
}

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

const BYTES = Buffer.from("twenty bytes of data");

describe("large media uploads", () => {
  it("refuses a file over 1 GB before any of its body is sent", async () => {
    const fixture = await serve();
    const over = String(ATTACHMENT_MAX_BYTES + 1);
    const refusal = { ok: false, error: { code: "bad_frame", message: "the file is over the 1 GB limit" } };

    const byLength = await rawPut(fixture, "/media", { "content-length": over });
    expect(byLength).toEqual({ status: 413, body: refusal });

    const bySize = await rawPut(fixture, "/media", { "content-length": "20", [MEDIA_SIZE_HEADER]: over });
    expect(bySize).toEqual({ status: 413, body: refusal });

    const part = mediaUploadPartPath(randomUUID(), 0);
    const byTotal = await rawPut(fixture, part, { "content-length": "20", [MEDIA_SIZE_HEADER]: over });
    expect(byTotal).toEqual({ status: 413, body: refusal });

    expect(await tempFiles(fixture)).toEqual([]);
    expect(mediaCount(fixture)).toBe(0);
  });

  it("stores a file sent in parts under the same id as one PUT", async () => {
    const fixture = await serve({ mediaPartBytes: 8 });
    const upload = randomUUID();
    const first = await putPart(fixture, upload, 0, BYTES.subarray(0, 8), BYTES.length);
    expect(first).toEqual({ status: 202, body: { received: 8 } });
    expect(await putPart(fixture, upload, 1, BYTES.subarray(8, 16))).toEqual({ status: 202, body: { received: 16 } });
    const done = await putPart(fixture, upload, 2, BYTES.subarray(16));
    const stored = { id: sha256(BYTES), name: "notes.txt", type: "text/plain", size: BYTES.length };
    expect(done).toEqual({ status: 201, body: stored });

    expect(await putWhole(fixture, BYTES)).toEqual({ status: 200, body: stored });
    expect(await tempFiles(fixture)).toEqual([]);
    expect(mediaCount(fixture)).toBe(1);
  });

  it("streams a 1 GB file through one PUT with flat memory", async () => {
    const fixture = await serve();
    const source = join(fixture.dataDir, "big.bin");
    await writeFile(source, "");
    await truncate(source, ATTACHMENT_MAX_BYTES);
    const base = process.memoryUsage().rss;
    let peak = base;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 20);
    try {
      const stored = await pipeFile(url(fixture, "/media"), source, {
        ...signed(fixture, "PUT", "/media"),
        "content-type": "application/octet-stream",
        "content-length": String(ATTACHMENT_MAX_BYTES),
        [MEDIA_NAME_HEADER]: "big.bin",
      });
      expect(stored).toMatchObject({ status: 201, body: { size: ATTACHMENT_MAX_BYTES } });
    } finally {
      clearInterval(sampler);
    }
    expect(peak - base).toBeLessThan(256 * 1024 * 1024);
    expect(await tempFiles(fixture)).toEqual([]);
  });

  it("cancels an upload and keeps no partial file", async () => {
    const fixture = await serve({ mediaPartBytes: 8 });
    const upload = randomUUID();
    expect((await putPart(fixture, upload, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);
    expect(await tempFiles(fixture)).toHaveLength(1);

    expect(await cancel(fixture, upload)).toBe(204);
    expect(await tempFiles(fixture)).toEqual([]);
    expect((await putPart(fixture, upload, 1, BYTES.subarray(8, 16))).status).toBe(404);
    expect(await cancel(fixture, upload)).toBe(204);
    expect(mediaCount(fixture)).toBe(0);
  });

  it("drops an upload whose part is out of order, too large, or has no length", async () => {
    const fixture = await serve({ mediaPartBytes: 8 });

    const skipped = randomUUID();
    expect((await putPart(fixture, skipped, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);
    expect((await putPart(fixture, skipped, 2, BYTES.subarray(16))).status).toBe(409);
    expect((await putPart(fixture, skipped, 1, BYTES.subarray(8, 16))).status).toBe(404);

    const large = randomUUID();
    expect((await putPart(fixture, large, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);
    expect((await putPart(fixture, large, 1, BYTES.subarray(8, 17))).status).toBe(413);
    expect((await putPart(fixture, large, 1, BYTES.subarray(8, 16))).status).toBe(404);

    const unmeasured = randomUUID();
    expect((await putPart(fixture, unmeasured, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);
    expect((await rawPut(fixture, mediaUploadPartPath(unmeasured, 1), { "transfer-encoding": "chunked" })).status).toBe(411);
    expect((await putPart(fixture, unmeasured, 1, BYTES.subarray(8, 16))).status).toBe(404);

    const restarted = randomUUID();
    expect((await putPart(fixture, restarted, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);
    expect((await putPart(fixture, restarted, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(409);
    expect((await putPart(fixture, restarted, 1, BYTES.subarray(8, 16))).status).toBe(404);

    const overflowing = randomUUID();
    expect((await putPart(fixture, overflowing, 0, BYTES.subarray(0, 8), 12)).status).toBe(202);
    expect((await putPart(fixture, overflowing, 1, BYTES.subarray(8, 16))).status).toBe(413);
    expect((await putPart(fixture, overflowing, 2, BYTES.subarray(16))).status).toBe(404);

    expect((await putPart(fixture, randomUUID(), 1, BYTES.subarray(8, 16))).status).toBe(404);
    expect(await tempFiles(fixture)).toEqual([]);
    expect(mediaCount(fixture)).toBe(0);
  });

  it("keeps an upload to the device that started it", async () => {
    const fixture = await serve({ mediaPartBytes: 8 });
    const other: Fixture = { ...fixture, device: await pairDevice(fixture, "Other laptop") };
    const upload = randomUUID();
    expect((await putPart(fixture, upload, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(202);

    expect((await putPart(other, upload, 1, BYTES.subarray(8, 16))).status).toBe(404);
    expect((await putPart(other, upload, 0, BYTES.subarray(0, 8), BYTES.length)).status).toBe(409);
    expect(await cancel(other, upload)).toBe(204);
    expect(await tempFiles(fixture)).toHaveLength(1);

    expect((await putPart(fixture, upload, 1, BYTES.subarray(8, 16))).status).toBe(202);
    expect((await putPart(fixture, upload, 2, BYTES.subarray(16))).status).toBe(201);
  });

  it("removes the partial file when the client disconnects mid-body", async () => {
    const fixture = await serve({ mediaPartBytes: 1024 * 1024 });
    const sent = Buffer.alloc(64 * 1024, 0x61);

    await abortMidBody(fixture, "/media", { "content-length": String(1024 * 1024) }, sent, sent.length);
    expect(mediaCount(fixture)).toBe(0);

    const upload = randomUUID();
    expect((await putPart(fixture, upload, 0, sent, 3 * sent.length)).status).toBe(202);
    await abortMidBody(fixture, mediaUploadPartPath(upload, 1), { "content-length": String(2 * sent.length) }, sent, 2 * sent.length);
    expect((await putPart(fixture, upload, 2, sent)).status).toBe(404);
    expect(mediaCount(fixture)).toBe(0);
  });

  it("refuses an upload that would leave less than the disk reserve free", async () => {
    let free = 0;
    const asked: string[] = [];
    const fixture = await serve({
      mediaFreeBytes: (dir) => {
        asked.push(dir);
        return Promise.resolve(free);
      },
    });
    const short = await putWhole(fixture, BYTES);
    expect(short.status).toBe(507);
    expect(short.body).toEqual({
      ok: false,
      error: {
        code: "unavailable",
        message: "the server has 0 bytes of free disk space and this file needs 2 GB",
      },
    });
    expect(asked[0]).toBe(join(fixture.dataDir, "media", "tmp"));

    free = BYTES.length + MEDIA_DISK_RESERVE_BYTES - 1;
    expect((await putWhole(fixture, BYTES)).status).toBe(507);
    expect((await putPart(fixture, randomUUID(), 0, BYTES, BYTES.length)).status).toBe(507);
    expect(await tempFiles(fixture)).toEqual([]);

    free += 1;
    expect((await putWhole(fixture, BYTES)).status).toBe(201);
  });

  it("clears leftover partial files when the server starts", async () => {
    const { home, dataDir } = tempHome();
    const leftover = join(dataDir, "media", "tmp", randomUUID());
    mkdirSync(dirname(leftover), { recursive: true });
    writeFileSync(leftover, "partial");
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    expect(await readdir(dirname(leftover)).catch(() => [])).toEqual([]);
  });

  it("sweeps an upload that has been idle for longer than a signed URL lives", async () => {
    const { dataDir } = tempHome();
    await mkdir(dataDir, { recursive: true });
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    databases.push(db);
    let clock = Date.parse("2026-11-30T00:00:00Z");
    const uploads = createMediaUploads({ db, dataDir, now: () => new Date(clock) });
    try {
      const upload = await uploads.begin({ id: randomUUID(), device: "test-box", total: 20, name: "a.txt", type: "text/plain" });
      if (upload === null) throw new Error("no upload");
      const part = await uploads.receive({ upload, part: 0, body: chunks(BYTES.subarray(0, 8)), stop: () => undefined });
      expect(part).toEqual({ kind: "received", received: 8 });

      clock += MEDIA_URL_TTL_SECONDS * 1000;
      await uploads.sweep();
      expect(uploads.find(upload.id, "test-box")).toBe(upload);

      clock += 1;
      await uploads.sweep();
      expect(uploads.find(upload.id, "test-box")).toBeNull();
      expect(await readdir(join(dataDir, "media", "tmp"))).toEqual([]);
    } finally {
      uploads.close();
    }
  });
});

describe("attachments for the model", () => {
  it("keeps old files on their owner across bot prompts, duplicate text and trailing cues", async () => {
    const { dataDir } = tempHome();
    const image = { media: "aa".repeat(32), name: "history.png", type: "image/png", size: 4 };
    const file = { ...image, type: "text/plain", name: "notes.txt" };
    await mkdir(dirname(mediaPath(dataDir, image.media)), { recursive: true });
    await writeFile(mediaPath(dataDir, image.media), "tiny");
    const common = { conversation: "c-1", createdAt: "2026-11-30T00:00:00Z", replaced: false, text: "same" };
    const rows: StoredMessage[] = [
      { message: { ...common, id: "owner-id", seq: 1, turn: "first", kind: "user", attachments: [image, file] }, output: null, step: null },
      { message: { ...common, id: "other-id", seq: 2, turn: "other", kind: "user", attachments: [] }, output: null, step: null },
    ];
    const media = await mediaByMessage({ rows, model: "claude-sonnet-4-5", dataDir });
    const model = "gpt-6.3-astra";
    const fresh = contextFor(rows.slice(0, 1), { id: "first", trigger: "user", inputMessageId: "owner-id" }, null, media);
    expect(JSON.stringify(buildPlanRequest({ model, messages: fresh, historyLength: 1 }).body.input)).toContain("input_image");
    let prefix: unknown[] = [];
    for (const trigger of ["bot", "worker", "wake", "bot"]) {
      const seq = rows.length + 1;
      const id = `prompt-${String(seq)}`;
      rows.push({
        message: { ...common, id, seq, turn: id, kind: "event", type: "turn-prompt" },
        output: null,
        step: null,
        turnPrompt: true,
      });
      const history = contextFor(rows, { id, trigger }, "same", media);
      expect(history[0]).toEqual({ ...fresh[0], turnStart: undefined });
      expect(history.slice(1, -1)).toEqual(Array.from({ length: seq - 2 }, () => ({ role: "user", text: "same" })));
      expect(history.at(-1)).toEqual({ role: "user", text: "same", turnStart: true });
      const messages = [...history, { role: "user" as const, text: "mention check" }];
      const input = buildPlanRequest({ model, messages, historyLength: history.length }).body.input as unknown[];
      expect(input.slice(0, prefix.length)).toEqual(prefix);
      expect(JSON.stringify(input[0])).toContain("history.png");
      expect(JSON.stringify(input[0])).toContain("notes.txt");
      expect(JSON.stringify(input)).not.toMatch(/input_image|owner-id|prompt-\d/);
      prefix = input.slice(0, -1);
    }
    const transferred = rows.map((row, index) => index === 0 ? { ...row, message: { ...row.message, turn: "prompt-3" } } : row);
    const current = contextFor(transferred.slice(0, 3), { id: "prompt-3", trigger: "bot" }, "same", media);
    expect(current[0]).toMatchObject({ turnStart: true });
    expect(current[2]).not.toHaveProperty("turnStart");
    expect(JSON.stringify(buildPlanRequest({ model, messages: current, historyLength: 3 }).body.input)).toContain("input_image");
  });

  it("inlines a small image and gives a large image to the bot as a path", async () => {
    const { dataDir } = tempHome();
    const small = { media: "aa".repeat(32), name: "small.png", type: "image/png", size: 4 };
    const large = { media: "bb".repeat(32), name: "large.png", type: "image/png", size: INLINE_IMAGE_MAX_BYTES + 1 };
    await mkdir(dirname(mediaPath(dataDir, small.media)), { recursive: true });
    await mkdir(dirname(mediaPath(dataDir, large.media)), { recursive: true });
    await writeFile(mediaPath(dataDir, small.media), "tiny");
    await writeFile(mediaPath(dataDir, large.media), "");
    await truncate(mediaPath(dataDir, large.media), large.size);
    expect((await stat(mediaPath(dataDir, large.media))).size).toBe(large.size);

    const row: StoredMessage = {
      message: {
        id: "m-1",
        conversation: "c-1",
        seq: 1,
        turn: null,
        createdAt: "2026-11-30T00:00:00Z",
        replaced: false,
        kind: "user",
        text: "see these",
        attachments: [small, large],
      },
      output: null,
      step: null,
    };
    const media = await mediaByMessage({ rows: [row], model: "claude-sonnet-4-5", dataDir });
    const contents = contextFor([row], { id: "turn-1", trigger: "user" }, null, media);
    expect(contents).toEqual([
      {
        role: "user",
        text: "see these",
        images: [
          {
            mediaType: "image/png",
            data: Buffer.from("tiny").toString("base64"),
            name: "small.png",
            path: mediaPath(dataDir, small.media),
          },
        ],
        files: [{ name: "large.png", type: "image/png", size: large.size, path: mediaPath(dataDir, large.media) }],
      },
    ]);
  });
});

async function serve(
  options: { mediaPartBytes?: number; mediaFreeBytes?: FreeBytes } = {},
): Promise<Fixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: () => undefined,
    mediaFreeBytes: options.mediaFreeBytes ?? (() => Promise.resolve(Number.MAX_SAFE_INTEGER)),
    ...(options.mediaPartBytes === undefined ? {} : { mediaPartBytes: options.mediaPartBytes }),
  });
  running.push(daemon);
  const device = await pairDevice({ daemon, dataDir, home }, "Test laptop");
  return { daemon, dataDir, home, device };
}

async function pairDevice(
  fixture: Pick<Fixture, "daemon" | "dataDir" | "home">,
  name: string,
): Promise<Device> {
  const paired = await run(["device", "pair", name], { env: { MARU_HOME: fixture.dataDir }, home: fixture.home });
  const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${paired.stdout}`);
  const key = newKey();
  const response = await pairOver(fixture.daemon.port, code, key);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

function signed(fixture: Fixture, method: MediaSignedMethod, pathname: string): Record<string, string> {
  const expires = Math.floor(Date.now() / 1000) + 60;
  const text = mediaSignedText({ method, pathname, expires, device: fixture.device.id });
  return {
    [MEDIA_DEVICE_HEADER]: fixture.device.id,
    [MEDIA_EXPIRES_HEADER]: String(expires),
    [MEDIA_SIGNATURE_HEADER]: sign(null, Buffer.from(text, "utf8"), fixture.device.key.privateKey).toString("base64url"),
  };
}

function url(fixture: Fixture, pathname: string): string {
  return `http://127.0.0.1:${String(fixture.daemon.port)}${pathname}`;
}

async function reply(response: Response): Promise<Reply> {
  const text = await response.text();
  return { status: response.status, body: text.length === 0 ? null : (JSON.parse(text) as unknown) };
}

async function putWhole(fixture: Fixture, body: Buffer): Promise<Reply> {
  const response = await fetch(url(fixture, "/media"), {
    method: "PUT",
    headers: { ...signed(fixture, "PUT", "/media"), "content-type": "text/plain", [MEDIA_NAME_HEADER]: "notes.txt" },
    body,
  });
  return reply(response);
}

async function putPart(fixture: Fixture, upload: string, part: number, body: Buffer, total?: number): Promise<Reply> {
  const pathname = mediaUploadPartPath(upload, part);
  const start =
    total === undefined
      ? {}
      : { "content-type": "text/plain", [MEDIA_NAME_HEADER]: "notes.txt", [MEDIA_SIZE_HEADER]: String(total) };
  const response = await fetch(url(fixture, pathname), {
    method: "PUT",
    headers: { ...signed(fixture, "PUT", pathname), ...start },
    body,
  });
  return reply(response);
}

async function cancel(fixture: Fixture, upload: string): Promise<number> {
  const pathname = mediaUploadPath(upload);
  const response = await fetch(url(fixture, pathname), { method: "DELETE", headers: signed(fixture, "DELETE", pathname) });
  await response.arrayBuffer();
  return response.status;
}

function rawPut(fixture: Fixture, pathname: string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(url(fixture, pathname), {
      method: "PUT",
      headers: {
        ...signed(fixture, "PUT", pathname),
        "content-type": "text/plain",
        [MEDIA_NAME_HEADER]: "notes.txt",
        ...headers,
      },
    });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        req.destroy();
        resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown });
      });
    });
    req.on("error", reject);
    req.flushHeaders();
  });
}

async function abortMidBody(
  fixture: Fixture,
  pathname: string,
  headers: Record<string, string>,
  sent: Buffer,
  written: number,
): Promise<void> {
  const req = request(url(fixture, pathname), {
    method: "PUT",
    headers: { ...signed(fixture, "PUT", pathname), "content-type": "text/plain", [MEDIA_NAME_HEADER]: "big.bin", ...headers },
  });
  req.on("error", () => undefined);
  req.write(sent);
  await waitFor(async () => {
    const sizes = await Promise.all((await tempFiles(fixture)).map(async (file) => (await stat(file)).size));
    return sizes.includes(written);
  });
  req.destroy();
  await waitFor(async () => (await tempFiles(fixture)).length === 0);
}

async function tempFiles(fixture: Fixture): Promise<string[]> {
  const dir = join(fixture.dataDir, "media", "tmp");
  const names = await readdir(dir).catch(() => []);
  return names.map((name) => join(dir, name));
}

function mediaCount(fixture: Fixture): number {
  const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
  databases.push(db);
  const row = db.prepare("SELECT COUNT(*) AS n FROM media").get();
  return typeof row?.n === "number" ? row.n : -1;
}

async function* chunks(...items: Buffer[]): AsyncGenerator<Buffer> {
  for (const item of items) yield await Promise.resolve(item);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function pipeFile(
  target: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, { method: "PUT", headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as unknown });
      });
      response.on("error", reject);
    });
    request.on("error", reject);
    createReadStream(path).pipe(request);
  });
}
