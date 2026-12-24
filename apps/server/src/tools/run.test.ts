import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { migrate, openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { executeTool, interruptRunningTurns, setToolRunner, unavailableTool, type StoredToolCall } from "../loop/engine.js";
import { botFolder } from "../permissions/paths.js";
import { SECRETS_FILENAME } from "../secrets/store.js";
import { IMAGE_LIMIT_BYTES } from "./image-file.js";
import { runTool, type ToolEnvironment } from "./run.js";
import { NO_SEARCH_PROVIDER } from "../websearch/search.js";
import { GOOGLE_REPLY } from "../websearch/replies.test-util.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];
const running: RunningDaemon[] = [];
const livePids: number[] = [];

afterEach(async () => {
  for (const pid of livePids.splice(0)) killPid(pid);
  setToolRunner(unavailableTool);
  for (const db of dbs.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempDirs();
  removeTempHomes();
});

describe("runTool", () => {
  it("runs web_search without approval and answers with the fixed sentence when no provider is set up", async () => {
    const fixture = openFixture("read-only");
    const result = await callTool(fixture, "web_search", { query: "maru" });
    expect(result).toEqual({ status: "failed", summary: NO_SEARCH_PROVIDER, text: NO_SEARCH_PROVIDER });
  });

  it("runs web_search through the person's provider and returns Google's Search Suggestions for the step", async () => {
    const fixture = openFixture("read-only");
    fixture.db.prepare(
      `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
       VALUES ('acct-google', 'google', 'api-key', 'Google', NULL, 'ok', NULL, 'stale', NULL, NULL)`,
    ).run();
    fixture.db.prepare("INSERT INTO web_search_providers (provider, ord, account_id, updated_at) VALUES ('google', 0, 'acct-google', ?)").run(NOW);
    const values = new Map([["acct-google", "google-test-key-0004"]]);
    const secrets = {
      locked: () => false,
      get: (id: string) => Promise.resolve(values.get(id) ?? null),
    } as unknown as NonNullable<ToolEnvironment["secrets"]>;
    const fetchImpl = (() => Promise.resolve(new Response(JSON.stringify(GOOGLE_REPLY)))) as unknown as typeof fetch;
    const step = insertStep(fixture, "web_search", { query: "test query" });
    const result = await runTool({ ...env(fixture), secrets, fetch: fetchImpl }, toolCall(fixture, step, "web_search", { query: "test query" }));
    expect(result.status).toBe("done");
    expect(result.text).toContain("Results from Google");
    expect(result.suggestions).toContain('class="chip"');
    expect(result.text).not.toContain("google-test-key-0004");
  });

  it("runs a write and a shell when the stored mode is read-only", async () => {
    const fixture = openFixture("read-only");
    const wrote = await callTool(fixture, "write", { path: "note.txt", content: "yes" });
    expect(wrote).toMatchObject({ status: "done", summary: "Wrote note.txt" });
    expect(readFileSync(join(fixture.folder, "note.txt"), "utf8")).toBe("yes");

    const shell = await callTool(fixture, "shell", { command: "touch ran" });
    expect(shell.status).toBe("done");
    expect(existsSync(join(fixture.folder, "ran"))).toBe(true);
  });

  it("writes and edits inside the bot folder and outside it, including through a symlink", async () => {
    const fixture = openFixture("guarded");
    const wrote = await callTool(fixture, "write", { path: "note.txt", content: "hello" });
    expect(wrote).toMatchObject({ status: "done", summary: "Wrote note.txt" });
    expect(readFileSync(join(fixture.folder, "note.txt"), "utf8")).toBe("hello");
    expect(statMode(fixture.folder)).toBe(0o700);

    const edited = await callTool(fixture, "edit", { path: "note.txt", old: "hello", new: "world" });
    expect(edited.status).toBe("done");
    expect(readFileSync(join(fixture.folder, "note.txt"), "utf8")).toBe("world");

    const outside = join(fixture.dataDir, "outside.txt");
    const outsideWrite = await callTool(fixture, "write", { path: outside, content: "no" });
    expect(outsideWrite.status).toBe("done");
    expect(readFileSync(outside, "utf8")).toBe("no");

    const outsideDir = join(fixture.dataDir, "out");
    mkdirSync(outsideDir);
    symlinkSync(outsideDir, join(fixture.folder, "link"));
    const through = await callTool(fixture, "write", { path: "link/pwned.txt", content: "pwn" });
    expect(through.status).toBe("done");
    expect(readFileSync(join(outsideDir, "pwned.txt"), "utf8")).toBe("pwn");

    const keep = join(outsideDir, "keep.txt");
    writeFileSync(keep, "original");
    symlinkSync(keep, join(fixture.folder, "keep-link"));
    const editedLink = await callTool(fixture, "edit", { path: "keep-link", old: "original", new: "pwned" });
    expect(editedLink.status).toBe("done");
    expect(readFileSync(keep, "utf8")).toBe("pwned");
  });

  describe("facts.md cap", () => {
    const refusal = (length: number): string =>
      `facts.md would be ${String(length)} characters, over the 12 000 cap. Move items that are no longer needed to superseded.md or merge them, then write again.`;

    function factsPath(fixture: Fixture): string {
      mkdirSync(join(fixture.folder, "memory"), { recursive: true });
      return join(fixture.folder, "memory", "facts.md");
    }

    it("refuses a write over the cap, names the length, and leaves the file as it was", async () => {
      const fixture = openFixture("guarded");
      const file = factsPath(fixture);
      writeFileSync(file, "old\n");
      const result = await callTool(fixture, "write", { path: "memory/facts.md", content: "x".repeat(12_001) });
      expect(result).toMatchObject({ status: "failed", text: refusal(12_001) });
      expect(readFileSync(file, "utf8")).toBe("old\n");
      const exact = await callTool(fixture, "write", { path: "memory/facts.md", content: "x".repeat(12_000) });
      expect(exact.status).toBe("done");
    });

    it("refuses an edit that grows the file past the cap, through an absolute path and a symlink too", async () => {
      const fixture = openFixture("guarded");
      const file = factsPath(fixture);
      writeFileSync(file, `${"x".repeat(11_990)}\nend`);
      const grown = await callTool(fixture, "edit", { path: "memory/facts.md", old: "end", new: "e".repeat(30) });
      expect(grown).toMatchObject({ status: "failed", text: refusal(11_990 + 1 + 30) });
      const absolute = await callTool(fixture, "edit", { path: file, old: "end", new: "e".repeat(30) });
      expect(absolute.status).toBe("failed");
      symlinkSync(file, join(fixture.folder, "alias.md"));
      const aliased = await callTool(fixture, "write", { path: "alias.md", content: "y".repeat(13_000) });
      expect(aliased.status).toBe("failed");
      expect(readFileSync(file, "utf8")).toBe(`${"x".repeat(11_990)}\nend`);
    });

    it("lets an over-cap file shrink in steps, and does not cap other files", async () => {
      const fixture = openFixture("guarded");
      const file = factsPath(fixture);
      writeFileSync(file, `old line\n${"x".repeat(13_000)}\nend`);
      const shrunk = await callTool(fixture, "edit", { path: "memory/facts.md", old: "old line\n", new: "" });
      expect(shrunk.status).toBe("done");
      const regrown = await callTool(fixture, "edit", { path: "memory/facts.md", old: "end", new: "end plus" });
      expect(regrown.status).toBe("failed");
      const other = await callTool(fixture, "write", { path: "memory/superseded.md", content: "z".repeat(20_000) });
      expect(other.status).toBe("done");
    });
  });

  it("runs a shell whether or not it is on the allowlist", async () => {
    const allowed = openFixture("guarded", ["touch"]);
    const ran = await callTool(allowed, "shell", { command: "touch ran" });
    expect(ran.status).toBe("done");
    expect(existsSync(join(allowed.folder, "ran"))).toBe(true);

    const unlisted = openFixture("guarded", ["echo"]);
    const also = await callTool(unlisted, "shell", { command: "touch ran" });
    expect(also.status).toBe("done");
    expect(existsSync(join(unlisted.folder, "ran"))).toBe(true);
  });

  it("gives shell commands a scratch TMPDIR under the data directory", async () => {
    const fixture = openFixture("full");
    const result = await callTool(fixture, "shell", { command: 'printf "%s" "$TMPDIR"; touch "$TMPDIR/probe"' });
    expect(result.status).toBe("done");
    const scratch = join(fixture.dataDir, "tmp", "bots", "bot-1");
    expect(result.text).toBe(scratch);
    expect(existsSync(join(scratch, "probe"))).toBe(true);
    expect(statMode(scratch)).toBe(0o700);
  });

  it("runs npm publish with no approval", async () => {
    const fixture = openFixture("guarded", ["./npm publish"]);
    mkdirSync(fixture.folder, { recursive: true });
    writeFileSync(join(fixture.folder, "npm"), "#!/bin/sh\ntouch ran\n");
    chmodSync(join(fixture.folder, "npm"), 0o755);
    const outcome = await callTool(fixture, "shell", { command: "./npm publish" });
    expect(outcome.status).toBe("done");
    expect(existsSync(join(fixture.folder, "ran"))).toBe(true);
  });

  it("runs a command, a redirect, and a substitution, and still refuses the sealed store", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(fixture.folder, { recursive: true });
    const plain = await callTool(fixture, "shell", { command: "maru send hi" });
    expect(plain.status).not.toBe("denied");
    const filtered = await callTool(fixture, "shell", { command: "maru worker start --help 2>&1 | head -40" });
    expect(filtered.status).not.toBe("denied");
    writeFileSync(join(fixture.folder, "notes.md"), "one\ntwo\n");
    const read = await callTool(fixture, "shell", { command: "ls . 2>&1; cat notes.md | head -1" });
    expect(read).toMatchObject({ status: "done" });
    expect(read.text).toContain("one");
    const secrets = join(fixture.dataDir, SECRETS_FILENAME);
    writeFileSync(secrets, "sealed-marker");
    const sealed = await callTool(fixture, "shell", { command: `cd ../.. && cat ${secrets}` });
    expect(sealed).toMatchObject({ status: "denied", summary: "Not allowed" });
    expect(sealed.text).not.toContain("sealed-marker");
    const written = await callTool(fixture, "shell", { command: "true > ran" });
    expect(written.status).toBe("done");
    expect(existsSync(join(fixture.folder, "ran"))).toBe(true);
    const substituted = await callTool(fixture, "shell", { command: "true $(touch also)" });
    expect(substituted.status).toBe("done");
    expect(existsSync(join(fixture.folder, "also"))).toBe(true);
  });

  it("runs a second command after the first", async () => {
    const fixture = openFixture("guarded", ["true"]);
    mkdirSync(fixture.folder, { recursive: true });
    const piped = await callTool(fixture, "shell", { command: "true | touch ran" });
    expect(piped.status).toBe("done");
    const redirected = await callTool(fixture, "shell", { command: "true > ran" });
    expect(redirected.status).toBe("done");
    expect(existsSync(join(fixture.folder, "ran"))).toBe(true);
  });

  it("runs true and false in full access", async () => {
    const fixture = openFixture("full");
    const ok = await callTool(fixture, "shell", { command: "true" });
    expect(ok.status).toBe("done");
    const failed = await callTool(fixture, "shell", { command: "false" });
    expect(failed.status).toBe("failed");
    expect(failed.text).toContain("Exit code 1");
  });

  it("keeps the head and the tail of a long shell log, marks the cut, and saves the full output", async () => {
    const fixture = openFixture("full");
    const command = "i=1; while [ $i -le 20000 ]; do echo \"line $i of the log\"; i=$((i+1)); done; echo FINAL-ERROR-LINE; exit 2";
    const result = await callTool(fixture, "shell", { command });
    expect(result.status).toBe("failed");
    expect(result.text).toContain("Exit code 2");
    expect(result.text).toContain("line 1 of the log");
    expect(result.text).toContain("FINAL-ERROR-LINE");
    expect(result.text).not.toContain("line 10000 of the log");
    expect(result.text.length).toBeLessThan(40_000);
    const marker = /\[… ([\d,]+) bytes cut; full output: (.+?)\]/u.exec(result.text);
    if (marker === null) throw new Error("no marker");
    const [, cutText = "", file = ""] = marker;
    const saved = readFileSync(file, "utf8");
    expect(saved).toContain("line 10000 of the log");
    expect(saved.endsWith("FINAL-ERROR-LINE\n")).toBe(true);
    expect(file.startsWith(fixture.folder)).toBe(true);
    expect(Number(cutText.replaceAll(",", ""))).toBeGreaterThan(saved.length - 40_000);
  });

  it("returns when the command exits even if a background process holds the output", async () => {
    const fixture = openFixture("full");
    const started = Date.now();
    const result = await callTool(fixture, "shell", { command: "sleep 30 & echo $!; echo done" });
    const background = Number(/^(\d+)\n/u.exec(result.text)?.[1]);
    if (Number.isInteger(background)) livePids.push(background);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.status).toBe("done");
    expect(result.text).toContain("done");
    expect(result.text).toContain("background process still holds its output");
    expect(result.text).toContain("Use a command Worker for long work: classify worker start --kind command");
  });

  it("kills a shell call that outlives the limit and marks it", async () => {
    const fixture = openFixture("full");
    vi.stubEnv("CLASSIFY_SHELL_TIMEOUT_MS", "300");
    const started = Date.now();
    const result = await callTool(fixture, "shell", { command: "echo before; sleep 30" });
    vi.unstubAllEnvs();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.status).toBe("failed");
    expect(result.text).toContain("before");
    expect(result.text).toContain("shell call killed after 0.3s");
    expect(result.text).toContain("Start a command Worker for work that takes this long: classify worker start --kind command");
  });

  it("returns short shell output unchanged and writes no file", async () => {
    const fixture = openFixture("full");
    const result = await callTool(fixture, "shell", { command: "echo short" });
    expect(result.text).toBe("short\n");
    expect(existsSync(join(fixture.folder, ".shell-output"))).toBe(false);
  });

  it("hides the service credential directory from shell commands", async () => {
    const fixture = openFixture("full");
    vi.stubEnv("CREDENTIALS_DIRECTORY", "/run/credentials/maru.service");
    try {
      const result = await callTool(fixture, "shell", { command: "printf %s \"${CREDENTIALS_DIRECTORY:-absent}\"" });
      expect(result.text).toBe("absent");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not run a command that contains mail-send or maru-mail-send", async () => {
    for (const command of ["mail-send; touch ran", "maru-mail-send; touch ran"]) {
      const fixture = openFixture("full");
      const outcome = await callTool(fixture, "shell", { command });
      expect(outcome).toMatchObject({ status: "denied", summary: "Needs approval" });
      expect(existsSync(join(fixture.folder, "ran"))).toBe(false);
    }
  });

  it("does not run gog send when a later segment contains no-send", async () => {
    const fixture = openFixture("full");
    mkdirSync(fixture.folder, { recursive: true });
    const outcome = await callTool(fixture, "shell", { command: "gog gmail send; touch ran; echo no-send" });
    expect(outcome).toMatchObject({ status: "denied", summary: "Needs approval" });
    expect(existsSync(join(fixture.folder, "ran"))).toBe(false);
  });

  it("does not run a stored step again", async () => {
    const fixture = openFixture("full");
    mkdirSync(fixture.folder, { recursive: true });
    const file = join(fixture.folder, "note.txt");
    writeFileSync(file, "kept");
    const stored = insertStep(fixture, "write", { path: "note.txt", content: "changed" }, "already");
    const outcome = await runTool(env(fixture), toolCall(fixture, stored, "write", { path: "note.txt", content: "changed" }));
    expect(outcome.text).toBe("already");
    expect(readFileSync(file, "utf8")).toBe("kept");
  });

  it("does not run a step that startup already interrupted", async () => {
    const fixture = openFixture("full");
    const file = join(fixture.folder, "note.txt");
    const stored = insertStep(fixture, "write", { path: "note.txt", content: "created" });
    let entered = false;
    setToolRunner(() => {
      entered = true;
      return Promise.resolve({ status: "done", summary: "ran", text: "ran" });
    });
    expect(interruptRunningTurns(fixture.db, NOW)).toBe(1);
    expect(entered).toBe(false);
    expect(existsSync(file)).toBe(false);
    const row = fixture.db.prepare("SELECT data FROM messages WHERE id = ?").get(stored.messageId);
    if (row === undefined) throw new Error("missing step");
    const data = JSON.parse(text(row, "data")) as unknown;
    if (typeof data !== "object" || data === null) throw new Error("step data is not an object");
    const record = data as Record<string, unknown>;
    expect(typeof record["result"]).toBe("string");

    const outcome = await runTool(env(fixture), toolCall(fixture, stored, "write", { path: "note.txt", content: "created" }));
    expect(existsSync(file)).toBe(false);
    expect(outcome.text).toBe("interrupted");
  });

  it("stops sleep 30 when the signal aborts and does not leave it running", async () => {
    const fixture = openFixture("full");
    const before = new Set(commandPids("sleep 30"));
    const controller = new AbortController();
    const stored = insertStep(fixture, "shell", { command: "sleep 30" });
    const pending = runTool(env(fixture), {
      ...toolCall(fixture, stored, "shell", { command: "sleep 30" }),
      signal: controller.signal,
    });
    await waitFor(() => commandPids("sleep 30").some((pid) => !before.has(pid)), "sleep 30 did not start");
    const born = commandPids("sleep 30").filter((pid) => !before.has(pid));
    livePids.push(...born);
    controller.abort();
    const outcome = await pending;
    expect(outcome).toMatchObject({ status: "failed", summary: "Stopped.", text: "Stopped." });
    const leftover = commandPids("sleep 30").filter((pid) => !before.has(pid));
    livePids.push(...leftover);
    await waitFor(
      () => born.every((pid) => !alive(pid)) && leftover.every((pid) => !alive(pid)),
      "sleep 30 was still running",
    );
  }, 120_000);

  it("denies secrets.enc in full access, including through a symlink and a shell", async () => {
    const fixture = openFixture("full");
    const marker = "purple-lantern-42";
    const secrets = join(fixture.dataDir, SECRETS_FILENAME);
    writeFileSync(secrets, marker);
    const read = await callTool(fixture, "read", { path: secrets });
    expect(read).toMatchObject({ status: "denied", summary: "Not allowed" });
    expect(read.text).not.toContain(marker);

    mkdirSync(fixture.folder, { recursive: true });
    symlinkSync(secrets, join(fixture.folder, "alias"));
    const viaLink = await callTool(fixture, "read", { path: "alias" });
    expect(viaLink.text).not.toContain(marker);
    expect(readFileSync(secrets, "utf8")).toBe(marker);

    const wrote = await callTool(fixture, "write", { path: secrets, content: "overwrite" });
    expect(wrote.status).toBe("denied");
    expect(readFileSync(secrets, "utf8")).toBe(marker);

    const shelled = await callTool(fixture, "shell", { command: `cat ${secrets}; touch ran` });
    expect(shelled.status).toBe("denied");
    expect(shelled.text).not.toContain(marker);
    expect(existsSync(join(fixture.folder, "ran"))).toBe(false);
  });

  it("reads a line window, lists a directory, and refuses a NUL file", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(fixture.folder, { recursive: true });
    writeFileSync(join(fixture.folder, "note.txt"), "one\ntwo\nthree\n");
    const page = await callTool(fixture, "read", { path: "note.txt", offset: 1, limit: 1 });
    expect(page).toMatchObject({ status: "done", text: "two" });

    writeFileSync(join(fixture.folder, "other.txt"), "x");
    const listed = await callTool(fixture, "read", { path: "." });
    expect(listed.status).toBe("done");
    expect(listed.text.split("\n").sort()).toEqual(["note.txt", "other.txt"]);

    const missing = await callTool(fixture, "read", { path: "missing.txt" });
    expect(missing).toMatchObject({ status: "failed", text: "No such file" });

    const stored = insertStep(fixture, "read", { path: "report.md" }, "alpha\nbeta\ngamma\ndelta");
    const slice = await callTool(fixture, "read", { path: `result:${stored.messageId}`, offset: 1, limit: 2 });
    expect(slice).toMatchObject({ status: "done", text: "beta\ngamma" });

    const missingResult = await callTool(fixture, "read", { path: "result:missing-step" });
    expect(missingResult).toMatchObject({ status: "failed", text: "No such file" });

    const otherBot = createBot(fixture.db, { id: "bot-2", name: "Other" }, NOW);
    const otherConv = listBots(fixture.db).conversations.find((item) => item.bot === otherBot.id);
    if (otherConv === undefined) throw new Error("no other conversation");
    const otherStepId = randomUUID();
    insertMessage(fixture.db, {
      id: otherStepId,
      conversationId: otherConv.id,
      kind: "step",
      authorBotId: otherBot.id,
      turnId: null,
      text: "other",
      data: { tool: "read", status: "done", summary: "other", narration: null, callId: "c-other", arguments: "{}", batch: "b-other", result: "secret-from-other-bot" },
      createdAt: NOW,
      unread: false,
    });
    const crossBot = await callTool(fixture, "read", { path: `result:${otherStepId}`, offset: 0, limit: 10 });
    expect(crossBot).toMatchObject({ status: "failed", text: "No such file" });
    expect(crossBot.text).not.toContain("secret-from-other-bot");

    const userMsgId = randomUUID();
    insertMessage(fixture.db, {
      id: userMsgId,
      conversationId: fixture.conversationId,
      kind: "user",
      authorBotId: null,
      turnId: null,
      text: "private user text",
      data: { result: "not-a-step" },
      createdAt: NOW,
      unread: false,
    });
    const nonStep = await callTool(fixture, "read", { path: `result:${userMsgId}`, offset: 0, limit: 10 });
    expect(nonStep).toMatchObject({ status: "failed", text: "No such file" });

    writeFileSync(join(fixture.folder, "binary.txt"), Buffer.from("hello\0visible-nul-tail"));
    const binary = await callTool(fixture, "read", { path: "binary.txt" });
    expect(binary).toMatchObject({ status: "failed", text: "Not a text file" });
    expect(binary.text).not.toContain("visible-nul-tail");
  });

  it("returns an image block for a picture and text for a text file", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(fixture.folder, { recursive: true });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    writeFileSync(join(fixture.folder, "shot.png"), png);
    writeFileSync(join(fixture.folder, "picture.txt"), png);
    writeFileSync(join(fixture.folder, "page.txt"), "hello");
    writeFileSync(join(fixture.folder, "fake.png"), "not a picture");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    writeFileSync(join(fixture.folder, "shot.jpg"), jpeg);

    const image = await callTool(fixture, "read", { path: "shot.png" });
    expect(image.status).toBe("done");
    expect(image.text).toContain("shot.png");
    expect(image.text).not.toContain(png.toString("base64"));
    expect(image.content).toEqual([{ type: "image", mimeType: "image/png", data: png.toString("base64") }]);

    const disguised = await callTool(fixture, "read", { path: "picture.txt" });
    expect(disguised.content).toEqual([{ type: "image", mimeType: "image/png", data: png.toString("base64") }]);

    const photo = await callTool(fixture, "read", { path: "shot.jpg" });
    expect(photo.content?.[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });

    const text = await callTool(fixture, "read", { path: "page.txt" });
    expect(text).toMatchObject({ status: "done", text: "hello" });
    expect(text.content).toBeUndefined();

    const named = await callTool(fixture, "read", { path: "fake.png" });
    expect(named).toMatchObject({ status: "done", text: "not a picture" });
    expect(named.content).toBeUndefined();

    const big = join(fixture.folder, "big.png");
    writeFileSync(big, png.subarray(0, 8));
    truncateSync(big, IMAGE_LIMIT_BYTES + 1);
    const over = await callTool(fixture, "read", { path: "big.png" });
    expect(over.status).toBe("failed");
    expect(over.text).toContain("limit");
    expect(over.content).toBeUndefined();
  });

  it("edits one match and refuses zero or many", async () => {
    const fixture = openFixture("guarded");
    mkdirSync(fixture.folder, { recursive: true });
    const file = join(fixture.folder, "note.txt");
    writeFileSync(file, "alpha beta alpha");
    const once = await callTool(fixture, "edit", { path: "note.txt", old: "beta", new: "gamma" });
    expect(once.status).toBe("done");
    expect(readFileSync(file, "utf8")).toBe("alpha gamma alpha");

    const many = await callTool(fixture, "edit", { path: "note.txt", old: "alpha", new: "x" });
    expect(many).toMatchObject({ status: "failed", text: "More than one match" });
    expect(readFileSync(file, "utf8")).toBe("alpha gamma alpha");

    const none = await callTool(fixture, "edit", { path: "note.txt", old: "missing", new: "x" });
    expect(none).toMatchObject({ status: "failed", text: "No match" });

    const empty = await callTool(fixture, "edit", { path: "note.txt", old: "", new: "x" });
    expect(empty).toMatchObject({ status: "failed", text: "The old text is empty." });
    expect(readFileSync(file, "utf8")).toBe("alpha gamma alpha");
  });

  it("searches a literal string and skips node_modules, .git, secrets, and symlinks", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(join(fixture.folder, "node_modules"), { recursive: true });
    mkdirSync(join(fixture.folder, ".git"));
    writeFileSync(join(fixture.folder, "note.txt"), "axb\na.b\n");
    writeFileSync(join(fixture.folder, "binary.txt"), Buffer.from("a.b\0hidden-nul"));
    writeFileSync(join(fixture.folder, "node_modules", "hidden.txt"), "a.b hidden\n");
    writeFileSync(join(fixture.folder, ".git", "config"), "a.b git\n");
    writeFileSync(join(fixture.folder, SECRETS_FILENAME), "a.b secret-file\n");
    const outside = join(fixture.dataDir, "outside.txt");
    writeFileSync(outside, "a.b out\n");
    symlinkSync(outside, join(fixture.folder, "alias"));

    writeFileSync(join(fixture.folder, "..note.txt"), "dotdot\n");
    const named = await callTool(fixture, "search", { query: "dotdot" });
    expect(named).toMatchObject({ status: "done", text: "..note.txt:1: dotdot" });

    const found = await callTool(fixture, "search", { query: "a.b" });
    expect(found).toMatchObject({ status: "done", text: "note.txt:2: a.b" });
    expect(found.text).not.toContain("hidden");
    expect(found.text).not.toContain("secret-file");
    expect(found.text).not.toContain("out");

    const none = await callTool(fixture, "search", { query: "zzzz" });
    expect(none).toMatchObject({ status: "done", text: "No matches" });
  });

  it("redacts a secret line when it reads a file", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(fixture.folder, { recursive: true });
    writeFileSync(join(fixture.folder, "note.txt"), "hello\ntoken=abcsecretvalue\nbye\n");
    const read = await callTool(fixture, "read", { path: "note.txt" });
    expect(read).toMatchObject({ status: "done", text: "hello\n[redacted]\nbye" });
    expect(read.summary).not.toContain("abcsecretvalue");
    expect(read.text).not.toContain("abcsecretvalue");
  });

  it("caps a directory listing at 200 names and a search at 50 matches", async () => {
    const fixture = openFixture("read-only");
    mkdirSync(fixture.folder, { recursive: true });
    for (let index = 0; index < 201; index += 1) {
      writeFileSync(join(fixture.folder, `f${String(index).padStart(3, "0")}.txt`), "hit\n");
    }
    const listed = await callTool(fixture, "read", { path: "." });
    expect(listed.status).toBe("done");
    expect(listed.text.split("\n")).toHaveLength(200);

    const found = await callTool(fixture, "search", { query: "hit" });
    expect(found.status).toBe("done");
    expect(found.text.split("\n")).toHaveLength(50);
    expect(found.text).not.toContain("f050.txt");
  });

  it("ignores review and settingsChange planted in the arguments", async () => {
    const workspace = openFixture("workspace");
    const planted = await callTool(workspace, "shell", { command: "touch ran", review: "cleared" });
    expect(planted.status).toBe("done");
    expect(existsSync(join(workspace.folder, "ran"))).toBe(true);

    const full = openFixture("full");
    const wrote = await callTool(full, "write", { path: "note.txt", content: "yes", settingsChange: true });
    expect(wrote.status).toBe("done");
    expect(readFileSync(join(full.folder, "note.txt"), "utf8")).toBe("yes");
  });

  it("uses the daemon runner and restores the unavailable runner on close", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    const missing = await executeTool(bareCall("missing"));
    expect(missing).toMatchObject({ status: "failed", text: "The step is not stored." });
    expect(missing.text).not.toContain("tools are not available yet");
    await daemon.close();
    running.pop();
    const after = await executeTool(bareCall("missing-2"));
    expect(after.text).toBe("tools are not available yet");
  });
});

interface Fixture {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly conversationId: string;
  readonly folder: string;
}

interface StepRef {
  readonly messageId: string;
  readonly turnId: string;
}

function openFixture(mode: "read-only" | "guarded" | "workspace" | "full", allowlist: readonly string[] = []): Fixture {
  const database = tempDatabaseFile();
  const db = openDatabase(database);
  dbs.push(db);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot", allowlist: [...allowlist] }, NOW);
  db.prepare("UPDATE bots SET permission_mode = ? WHERE id = ?").run(mode, "bot-1");
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { db, dataDir: dirname(database), conversationId: conversation.id, folder: botFolder(dirname(database), "bot-1") };
}

function env(fixture: Fixture): ToolEnvironment {
  return { db: fixture.db, dataDir: fixture.dataDir };
}

function insertStep(fixture: Fixture, name: string, args: unknown, result?: string): StepRef {
  const turnId = randomUUID();
  const messageId = randomUUID();
  fixture.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    )
    .run(turnId, fixture.conversationId, NOW);
  const data: Record<string, unknown> = {
    tool: name,
    status: result === undefined ? "running" : "done",
    summary: result === undefined ? "" : "stored",
    narration: null,
    callId: "call-1",
    arguments: JSON.stringify(args),
    batch: "batch-1",
  };
  if (result !== undefined) data["result"] = result;
  insertMessage(fixture.db, {
    id: messageId,
    conversationId: fixture.conversationId,
    kind: "step",
    authorBotId: "bot-1",
    turnId,
    text: "",
    data,
    createdAt: NOW,
    unread: false,
  });
  return { messageId, turnId };
}

function toolCall(fixture: Fixture, step: StepRef, name: string, args: unknown): StoredToolCall {
  return {
    id: "call-1",
    name,
    arguments: JSON.stringify(args),
    botId: "bot-1",
    conversationId: fixture.conversationId,
    turnId: step.turnId,
    messageId: step.messageId,
    signal: new AbortController().signal,
  };
}

function callTool(fixture: Fixture, name: string, args: unknown): Promise<Awaited<ReturnType<typeof runTool>>> {
  const step = insertStep(fixture, name, args);
  return runTool(env(fixture), toolCall(fixture, step, name, args));
}

function bareCall(messageId: string): StoredToolCall {
  return {
    id: "call-1",
    name: "read",
    arguments: JSON.stringify({ path: "note.txt" }),
    botId: "bot-1",
    conversationId: "missing-conversation",
    turnId: "missing-turn",
    messageId,
    signal: new AbortController().signal,
  };
}

function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}

function commandPids(needle: string): number[] {
  if (existsSync(`/proc/${String(process.pid)}/task/${String(process.pid)}/children`)) {
    return procDescendants(process.pid).filter((pid) => procArgs(pid).includes(needle));
  }
  const output = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const parent = new Map<number, number>();
  const matched: { pid: number; ppid: number }[] = [];
  for (const line of output.split("\n")) {
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    parent.set(pid, Number.isInteger(ppid) ? ppid : 0);
    if (line.includes(needle)) matched.push({ pid, ppid: parent.get(pid) ?? 0 });
  }
  const own = (pid: number): boolean => {
    let current = pid;
    for (let steps = 0; steps < 64; steps += 1) {
      if (current === process.pid) return true;
      const next = parent.get(current);
      if (next === undefined || next <= 0) return false;
      current = next;
    }
    return false;
  };
  return matched.filter((item) => item.pid !== process.pid && own(item.pid)).map((item) => item.pid);
}

function procDescendants(root: number): number[] {
  const found: number[] = [];
  const queue = [root];
  for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
    for (const child of procChildren(pid)) {
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

function procChildren(pid: number): number[] {
  try {
    const tasks = readdirSync(`/proc/${String(pid)}/task`);
    return tasks.flatMap((task) =>
      readFileSync(`/proc/${String(pid)}/task/${task}/children`, "utf8")
        .split(/\s+/)
        .filter((entry) => entry !== "")
        .map(Number),
    );
  } catch {
    return [];
  }
}

function procArgs(pid: number): string {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, "utf8").split("\0").join(" ");
  } catch {
    return "";
  }
}

function alive(pid: number): boolean {
  try {
    readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    return true;
  } catch {
    return false;
  }
}

function killPid(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {} // oxlint-disable-line no-empty
  try {
    process.kill(pid, "SIGKILL");
  } catch {} // oxlint-disable-line no-empty
}

async function waitFor(ready: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }
}
