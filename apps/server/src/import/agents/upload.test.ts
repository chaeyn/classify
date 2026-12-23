import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join, relative, sep } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_QUERY_DEVICE,
  MEDIA_QUERY_EXPIRES,
  MEDIA_QUERY_SIGNATURE,
  MEDIA_SIGNATURE_HEADER,
  mediaSignedText,
} from "@chaeyn/classify-protocol";
import { callMethod } from "../../cli/client.js";
import { run } from "../../cli/run.js";
import { DIRECTORY_MODE, FILE_MODE } from "../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { newKey, pairOver, type TestKey } from "../../protocol/test-client.test-util.js";
import { systemPath } from "../../test/system-path.test-util.js";
import { agentSource } from "./registry.js";
import { listAllowlisted } from "./stage.js";
import {
  IMPORT_UPLOAD_LIMIT_BYTES,
  IMPORT_UPLOAD_TTL_MS,
  createUploadStore,
  isImportUploadPath,
  uploadDevice,
  uploadTicketOf,
  type UploadStore,
} from "./upload.js";

const STARTED = Date.parse("2026-01-02T03:04:05.000Z");
const EXPIRES = "2026-01-02T03:14:05.000Z";
const LIMIT = 64 * 1024;
const TOKEN = "token=fixture-token-value";
const SENTINEL = "OUTSIDE-ALLOWLIST-SENTINEL";
const FOLDER = "import/codex-2026-01-02";

const AGENTS = "codex instructions\n";
const MEMORY = "codex memory\n";
const NOTE = "rollout note\n";
const MINE = "---\nname: mine\ndescription: A mined skill.\n---\nMine body.\n";
const GENERATED = "---\nname: generated\ndescription: A generated skill.\n---\nGenerated body.\n";
const PROMPT = ["---", "description: Say hello", 'argument-hint: "[name]"', "---", "Hello $ARGUMENTS", ""].join("\n");

const REPORT = `| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 0 | 0 |
| messages | 0 | 0 |
| steps | 0 | 0 |
| memory files | 4 | 3 |
| skills | 3 | 3 |

Skipped:
- secret memories/secret.md: withheld
`;

const running: RunningDaemon[] = [];
const stores: UploadStore[] = [];
let clock = STARTED;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

afterAll(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("upload tickets", () => {
  it("issues a 10 minute ticket and removes its folder when the ticket expires", async () => {
    expect(IMPORT_UPLOAD_LIMIT_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(IMPORT_UPLOAD_TTL_MS).toBe(10 * 60 * 1000);
    expect(isImportUploadPath("/import/abc")).toBe(true);
    expect(isImportUploadPath("/import/abc/def")).toBe(false);
    expect(isImportUploadPath("/import/")).toBe(false);
    expect(isImportUploadPath(null)).toBe(false);
    expect(uploadTicketOf(undefined)).toBeNull();
    expect(uploadTicketOf("dev-1")).toBeNull();
    expect(uploadTicketOf("upload:abc")).toBe("abc");
    expect(uploadDevice("abc")).toBe("upload:abc");

    let clock = STARTED;
    const { dataDir } = tempHome();
    const store = createUploadStore(dataDir, () => new Date(clock));
    stores.push(store);
    const started = await store.start("codex");
    expect(started.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(started.path).toBe(`/import/${started.ticket}`);
    expect(started.expiresAt).toBe(EXPIRES);
    const dir = join(dataDir, "import", "upload", started.ticket);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), AGENTS);
    clock += IMPORT_UPLOAD_TTL_MS;
    await store.sweep();
    expect(existsSync(dir)).toBe(false);
    await expect(store.staged(started.ticket, "codex")).rejects.toMatchObject({
      message: "the upload ticket has expired",
    });
  });

  it("refuses an unknown, waiting, reused, or mismatched ticket", async () => {
    const { dataDir } = tempHome();
    const store = createUploadStore(dataDir, () => new Date(STARTED));
    stores.push(store);
    await expect(store.staged("a".repeat(43), "codex")).rejects.toMatchObject({ message: "unknown upload ticket" });
    const waiting = await store.start("codex");
    await expect(store.staged(waiting.ticket, "codex")).rejects.toMatchObject({
      message: "the upload has not arrived",
    });
    const staged = await store.start("codex");
    const slot = await store.beginPut(staged.ticket);
    if (!slot.ok) throw new Error(slot.message);
    expect(slot.source).toBe("codex");
    expect(store.commit(staged.ticket)).toBe("ok");
    expect(await store.beginPut(staged.ticket)).toEqual({ ok: false, message: "the upload ticket was already used" });
    await expect(store.staged(staged.ticket, "claude-code")).rejects.toMatchObject({
      message: "the upload is for another source",
    });
    await expect(store.staged(staged.ticket, "codex")).resolves.toMatchObject({
      relativeDir: `import/upload/${staged.ticket}`,
    });
    store.beginRead(staged.ticket);
    await store.finish(staged.ticket);
    await expect(store.staged(staged.ticket, "codex")).rejects.toMatchObject({
      message: "the upload ticket was already used",
    });
  });
});

describe("PUT /import/<ticket>", () => {
  let daemon: RunningDaemon;
  let dataDir = "";
  let home = "";
  let device: { id: string; key: TestKey };

  beforeAll(async () => {
    const dirs = tempHome();
    dataDir = dirs.dataDir;
    home = dirs.home;
    daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      now: () => new Date(clock),
      importUploadLimitBytes: LIMIT,
      runEnv: { HOME: home, PATH: systemPath(), LANG: "C" },
    });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-test", name: "Test Bot" });
    device = await pairedDevice(daemon, dataDir, home);
  });

  it("refuses an unsigned, badly signed, query-signed, revoked, or expired signature", async () => {
    const missing = await fetch(`http://127.0.0.1:${String(daemon.port)}/nope`);
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toContain("PUT /import/<ticket>");

    const ticket = await startTicket(daemon.socketPath);
    const tiny = archive([member("AGENTS.md", AGENTS)]);
    const unsigned = await fetch(uploadUrl(daemon.port, ticket), { method: "PUT", body: tiny });
    expect(unsigned.status).toBe(401);
    expect(await errorOf(unsigned)).toEqual({ code: "unauthorized", message: "unknown device or bad signature" });
    expect(existsSync(join(dataDir, "import", "upload", ticket))).toBe(false);

    const bad = await signedPut(daemon.port, device, ticket, tiny, { signature: "not-a-signature" });
    expect(bad.status).toBe(401);
    expect((await errorOf(bad)).message).toBe("unknown device or bad signature");

    const expires = Math.floor(clock / 1000) + 120;
    const pathname = `/import/${ticket}`;
    const url = new URL(uploadUrl(daemon.port, ticket));
    url.searchParams.set(MEDIA_QUERY_DEVICE, device.id);
    url.searchParams.set(MEDIA_QUERY_EXPIRES, String(expires));
    url.searchParams.set(MEDIA_QUERY_SIGNATURE, mediaSignature(device.key, pathname, expires, device.id));
    const query = await fetch(url, { method: "PUT", body: tiny });
    expect(query.status).toBe(401);

    const stale = await signedPut(daemon.port, device, ticket, tiny, { expires: Math.floor(clock / 1000) - 5 });
    expect(stale.status).toBe(401);
    expect((await errorOf(stale)).message).toBe("unknown device or bad signature");

    const other = await pairedDevice(daemon, dataDir, home, "Other laptop");
    await callMethod(daemon.socketPath, "device.revoke", { id: other.id, key: "revoke-upload-1" });
    const revoked = await signedPut(daemon.port, other, ticket, tiny);
    expect(revoked.status).toBe(401);
    expect(await errorOf(revoked)).toEqual({ code: "revoked", message: "this device was revoked" });
    expect(namesUnder(join(dataDir, "import"))).toEqual([]);
  });

  it("refuses a body over the limit and leaves nothing on disk", async () => {
    const declared = await startTicket(daemon.socketPath);
    const before = namesUnder(join(dataDir, "import"));
    const oversized = await signedPut(daemon.port, device, declared, Buffer.alloc(LIMIT + 1));
    expect(oversized.status).toBe(413);
    expect(await errorOf(oversized)).toEqual({ code: "bad_frame", message: "upload is over the limit" });
    expect(namesUnder(join(dataDir, "import"))).toEqual(before);
    expect(existsSync(join(dataDir, "import", "upload", `.partial-${declared}.tar`))).toBe(false);

    const streamed = await startTicket(daemon.socketPath);
    const chunked = await putChunked(daemon.port, device, streamed, Buffer.alloc(LIMIT + 100));
    expect(chunked.status).toBe(413);
    expect(chunked.body).toContain("upload is over the limit");
    expect(existsSync(join(dataDir, "import", "upload", streamed))).toBe(false);
    expect(existsSync(join(dataDir, "import", "upload", `.partial-${streamed}.tar`))).toBe(false);
    const retry = await signedPut(daemon.port, device, streamed, archive([member("AGENTS.md", AGENTS)]));
    expect(retry.status).toBe(201);
  });

  it("refuses a member outside the folder or a link, and unpacks nothing", async () => {
    const sentinel = join(dataDir, "import", "upload", "escape");
    mkdirSync(dirname(sentinel), { recursive: true });
    writeFileSync(sentinel, "keep\n");
    const slipped = await startTicket(daemon.socketPath);
    const escape = await signedPut(
      daemon.port,
      device,
      slipped,
      archive([member("AGENTS.md", AGENTS), member("../escape", "replaced\n"), member("/escape", "absolute\n")]),
    );
    expect(escape.status).toBe(400);
    expect((await errorOf(escape)).message).toBe("the archive has a member outside the staging folder");
    expect(readFileSync(sentinel, "utf8")).toBe("keep\n");
    expect(existsSync(join(dataDir, "import", "upload", slipped))).toBe(false);

    const linked = await startTicket(daemon.socketPath);
    const linkRoot = join(home, "link-root");
    writeText(join(linkRoot, "AGENTS.md"), AGENTS);
    symlinkSync("AGENTS.md", join(linkRoot, "link"));
    const linkTar = pack(linkRoot, ["AGENTS.md", "link"]);
    const links = await signedPut(daemon.port, device, linked, linkTar);
    expect(links.status).toBe(400);
    expect((await errorOf(links)).message).toBe("the archive has a member that is not a regular file");
    expect(existsSync(join(dataDir, "import", "upload", linked))).toBe(false);

    const hardRoot = join(home, "hard-root");
    writeText(join(hardRoot, "AGENTS.md"), AGENTS);
    linkSync(join(hardRoot, "AGENTS.md"), join(hardRoot, "hard"));
    const hard = await signedPut(daemon.port, device, await startTicket(daemon.socketPath), pack(hardRoot, ["AGENTS.md", "hard"]));
    expect(hard.status).toBe(400);
    expect((await errorOf(hard)).message).toBe("the archive has a member that is not a regular file");
    rmSync(sentinel);
  });

  it("refuses a ticket that has not arrived, belongs to another source, expired, or was already used", async () => {
    const waiting = await startTicket(daemon.socketPath);
    await expect(importUpload(daemon.socketPath, waiting)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the upload has not arrived",
    });

    const other = await startTicket(daemon.socketPath);
    const put = await signedPut(daemon.port, device, other, archive([member("AGENTS.md", AGENTS)]));
    expect(put.status).toBe(201);
    await expect(importUpload(daemon.socketPath, other, "claude-code")).rejects.toMatchObject({
      code: "invalid_params",
      message: "the upload is for another source",
    });
    expect(existsSync(join(dataDir, "import", "upload", other))).toBe(true);
    const dry = await importUpload(daemon.socketPath, other, "codex", true);
    expect(dry.folder).toBe(FOLDER);
    expect(existsSync(join(dataDir, "import", "upload", other))).toBe(false);
    await expect(importUpload(daemon.socketPath, other)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the upload ticket was already used",
    });
  });

  it("imports an uploaded fixture with the same report as a local import", async () => {
    const root = join(home, "codex");
    writeFixture(root);
    const local = await callMethod(
      daemon.socketPath,
      "import.run",
      { source: "codex", bot: "bot-test", from: root, dryRun: true },
      30_000,
    );
    const ticket = await startTicket(daemon.socketPath);
    const tar = pack(root, ["."]);
    expect(tar.length).toBeLessThan(LIMIT);
    const put = await signedPut(daemon.port, device, ticket, tar);
    expect(put.status).toBe(201);
    const stagedDir = join(dataDir, "import", "upload", ticket);
    const expected = await listAllowlisted(root, agentSource("codex").allow);
    expect(await listAllowlisted(stagedDir, agentSource("codex").allow)).toEqual(expected);
    expect(relativeFiles(stagedDir)).toEqual(expected);
    expect(treeContains(stagedDir, SENTINEL)).toBe(false);
    expect(mode(stagedDir)).toBe(DIRECTORY_MODE);
    expect(mode(join(stagedDir, "AGENTS.md"))).toBe(FILE_MODE);

    const uploaded = await importUpload(daemon.socketPath, ticket);
    expect(uploaded.report).toBe(local.report);
    expect(uploaded.report).toBe(REPORT);
    expect(uploaded.folder).toBe(local.folder);
    expect(uploaded.folder).toBe(FOLDER);
    expect(readFileSync(join(dataDir, FOLDER, "report.md"), "utf8")).toBe(REPORT);
    expect(existsSync(join(dataDir, "import", "upload", ticket))).toBe(false);
    expect(existsSync(join(dataDir, FOLDER, "staging"))).toBe(false);
    expect(treeContains(dataDir, TOKEN)).toBe(false);
    expect(treeContains(dataDir, SENTINEL)).toBe(false);
    expect(treeContains(dataDir, "SYSTEM-SKILL-SENTINEL")).toBe(false);
    expect(readFileSync(join(dataDir, "skills", "mine", "SKILL.md"), "utf8")).toBe(MINE);
    await expect(importUpload(daemon.socketPath, ticket)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the upload ticket was already used",
    });
    const again = await signedPut(daemon.port, device, ticket, tar);
    expect(again.status).toBe(401);
    expect((await errorOf(again)).message).toBe("the upload ticket was already used");
  });

  it("removes an expired ticket and the folder a previous process left behind", async () => {
    const ticket = await startTicket(daemon.socketPath);
    const put = await signedPut(daemon.port, device, ticket, archive([member("AGENTS.md", AGENTS)]));
    expect(put.status).toBe(201);
    const dir = join(dataDir, "import", "upload", ticket);
    expect(existsSync(dir)).toBe(true);
    clock += IMPORT_UPLOAD_TTL_MS;
    const expiredPut = await signedPut(daemon.port, device, ticket, archive([member("AGENTS.md", AGENTS)]));
    expect(expiredPut.status).toBe(401);
    expect((await errorOf(expiredPut)).message).toBe("the upload ticket has expired");
    await expect(importUpload(daemon.socketPath, ticket)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the upload ticket has expired",
    });
    expect(existsSync(dir)).toBe(false);

    const orphan = await startTicket(daemon.socketPath);
    const orphanDir = join(dataDir, "import", "upload", orphan);
    mkdirSync(orphanDir, { recursive: true });
    writeFileSync(join(orphanDir, "AGENTS.md"), AGENTS);
    await daemon.close();
    const next = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      runEnv: { HOME: home, PATH: systemPath() },
    });
    running.push(next);
    expect(existsSync(orphanDir)).toBe(false);
    await next.close();
  });
});

async function startTicket(socketPath: string): Promise<string> {
  const started = await callMethod(socketPath, "import.upload.start", { source: "codex" });
  return started.ticket;
}

function importUpload(socketPath: string, ticket: string, source: "codex" | "claude-code" = "codex", dryRun = false) {
  return callMethod(socketPath, "import.run", { source, bot: "bot-test", device: uploadDevice(ticket), dryRun }, 30_000);
}

async function pairedDevice(
  daemon: RunningDaemon,
  dataDir: string,
  home: string,
  name = "Test laptop",
): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error("pairing did not print a code");
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

function uploadUrl(port: number, ticket: string): string {
  return `http://127.0.0.1:${String(port)}/import/${ticket}`;
}

function mediaSignature(key: TestKey, pathname: string, expires: number, device: string): string {
  return sign(null, Buffer.from(mediaSignedText({ method: "PUT", pathname, expires, device }), "utf8"), key.privateKey).toString(
    "base64url",
  );
}

async function signedPut(
  port: number,
  device: { id: string; key: TestKey },
  ticket: string,
  body: Buffer,
  options: { expires?: number; signature?: string } = {},
): Promise<Response> {
  const expires = options.expires ?? Math.floor(clock / 1000) + 120;
  const pathname = `/import/${ticket}`;
  const signature = options.signature ?? mediaSignature(device.key, pathname, expires, device.id);
  return fetch(uploadUrl(port, ticket), {
    method: "PUT",
    headers: {
      [MEDIA_DEVICE_HEADER]: device.id,
      [MEDIA_EXPIRES_HEADER]: String(expires),
      [MEDIA_SIGNATURE_HEADER]: signature,
    },
    body,
  });
}

function putChunked(
  port: number,
  device: { id: string; key: TestKey },
  ticket: string,
  body: Buffer,
): Promise<{ status: number; body: string }> {
  const expires = Math.floor(clock / 1000) + 120;
  const pathname = `/import/${ticket}`;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method: "PUT",
        path: pathname,
        headers: {
          [MEDIA_DEVICE_HEADER]: device.id,
          [MEDIA_EXPIRES_HEADER]: String(expires),
          [MEDIA_SIGNATURE_HEADER]: mediaSignature(device.key, pathname, expires, device.id),
        },
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          parts.push(chunk);
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  const body = (await response.json()) as { error?: { code?: string; message?: string } };
  return { code: body.error?.code ?? "", message: body.error?.message ?? "" };
}

function writeFixture(root: string): void {
  writeText(join(root, "AGENTS.md"), AGENTS);
  writeText(join(root, "memories", "MEMORY.md"), MEMORY);
  writeText(join(root, "memories", "rollout_summaries", "note.md"), NOTE);
  writeText(join(root, "memories", "secret.md"), `${TOKEN}\n`);
  writeText(join(root, "memories", "pic.png"), "PNG-SENTINEL\n");
  writeText(join(root, "memories", "skills", "generated", "SKILL.md"), GENERATED);
  writeText(join(root, "skills", "mine", "SKILL.md"), MINE);
  writeText(join(root, "skills", ".system", "hidden", "SKILL.md"), "SYSTEM-SKILL-SENTINEL\n");
  writeText(join(root, "prompts", "hello.md"), PROMPT);
  writeText(join(root, "prompts", "nested", "nope.md"), "NESTED-PROMPT\n");
  writeText(join(root, "auth.json"), `${SENTINEL}\n`);
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function pack(root: string, names: readonly string[]): Buffer {
  const dest = join(dirname(root), `${relative(dirname(root), root)}.tar`);
  const result = spawnSync("tar", ["-cf", dest, "-C", root, ...names], { stdio: "ignore" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("tar could not pack the fixture");
  return readFileSync(dest);
}

function member(name: string, body: string): Buffer {
  const data = Buffer.from(body, "utf8");
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header(name, data.length), data, Buffer.alloc(pad)]);
}

function archive(members: readonly Buffer[]): Buffer {
  return Buffer.concat([...members, Buffer.alloc(1024)]);
}

function header(name: string, size: number): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(name, 0, "ascii");
  writeOctal(block, 100, 8, 0o644);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, size);
  writeOctal(block, 136, 12, 0);
  block.fill(0x20, 148, 156);
  block.write("0", 156, "ascii");
  block.write("ustar", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
  block[154] = 0;
  block[155] = 0x20;
  return block;
}

function writeOctal(block: Buffer, offset: number, length: number, value: number): void {
  block.write(value.toString(8).padStart(length - 1, "0"), offset, "ascii");
  block[offset + length - 1] = 0;
}

function mode(path: string): number {
  return lstatSync(path).mode & 0o777;
}

function relativeFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      found.push(relative(root, absolute).split(sep).join("/"));
    }
  };
  walk(root);
  found.sort();
  return found;
}

function namesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return relativeFiles(dir);
}

function treeContains(dir: string, needle: string): boolean {
  if (!existsSync(dir)) return false;
  const bytes = Buffer.from(needle);
  const walk = (current: string): boolean => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (walk(absolute)) return true;
        continue;
      }
      if (entry.isFile() && readFileSync(absolute).includes(bytes)) return true;
    }
    return false;
  };
  return walk(dir);
}
