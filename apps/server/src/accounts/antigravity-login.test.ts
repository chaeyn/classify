import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Account } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  ANTIGRAVITY_CODE,
  ANTIGRAVITY_LANDING_URL,
  ANTIGRAVITY_LOGIN_URL,
  bootCopilotWorld,
  closeCopilotWorlds,
  type CopilotWorld,
} from "../workers/copilot-world.test-util.js";
import { signInFailureLine, signInLinkIn } from "./device-code-login.js";

const WRONG_CODE = "4/0Awrong-authorization-code-9876543210";

afterEach(async () => {
  await closeCopilotWorlds();
});

function phases(world: CopilotWorld, account = "engine:antigravity"): readonly unknown[] {
  return world.frames.flatMap((frame) => {
    if (frame.event !== "account.signIn" || frame.data.account !== account) return [];
    expect(frame.data.engine).toBe("antigravity");
    expect(frame.data.signIn).toEqual(expect.stringMatching(/^sgn-/));
    const { signIn: _id, account: _account, engine: _engine, ...rest } = frame.data;
    return [rest];
  });
}

async function addAntigravity(world: CopilotWorld, id: string, label = id): Promise<Account> {
  return callMethod(world.daemon.socketPath, "account.add", {
    kind: "subscription",
    id,
    label,
    engine: "antigravity",
  });
}

async function accountById(world: CopilotWorld, id: string): Promise<Account | undefined> {
  const { accounts } = await callMethod(world.daemon.socketPath, "account.list", {});
  return accounts.find((account) => account.id === id);
}

function folderOf(world: CopilotWorld, id: string): string {
  return join(world.dataDir, "antigravity-accounts", id);
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) return filesUnder(path);
    return stat.isFile() ? [path] : [];
  });
}

function storedText(world: CopilotWorld): readonly string[] {
  const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
  const rows = ["events", "workers", "messages"].map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all()));
  database.close();
  return [
    readFileSync(join(world.fakeDir, "argv"), "utf8"),
    ...rows,
    JSON.stringify(world.frames),
    world.logs.join(""),
    ...filesUnder(world.dataDir).map((path) => readFileSync(path).toString("latin1")),
  ];
}

describe("Antigravity sign-in driven by Classify Server", () => {
  it("reads the Google link from the agy acp --login output", () => {
    const output = [
      "Open this link in a browser to log in with Google:",
      `  ${ANTIGRAVITY_LOGIN_URL}`,
      "Then paste the authorization code, or the full URL of the page you land on, and press Enter:",
      "",
    ].join("\r\n");
    expect(ANTIGRAVITY_LOGIN_URL.length).toBeGreaterThan(600);
    expect(ANTIGRAVITY_LOGIN_URL.length).toBeLessThan(2048);
    expect(signInLinkIn(output)).toEqual({ url: ANTIGRAVITY_LOGIN_URL });
    expect(signInLinkIn(output.slice(0, output.indexOf("&state=")))).toBeNull();
    const wrapped = [
      "Open this link in a browser to log in with Google:",
      ANTIGRAVITY_LOGIN_URL.slice(0, 70),
      ANTIGRAVITY_LOGIN_URL.slice(70),
      "Then paste the authorization code, or the full URL of the page you land on, and press Enter:",
    ].join("\n");
    expect(signInLinkIn(wrapped)).toEqual({ url: ANTIGRAVITY_LOGIN_URL });
    expect(signInFailureLine(`${ANTIGRAVITY_LOGIN_URL}\nlogin failed: the authorization code was not accepted\n${ANTIGRAVITY_LOGIN_URL}`)).toBe(
      "login failed: the authorization code was not accepted",
    );
  });

  it("runs agy acp --login, hands the code to its terminal, and sends the phases in order", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    expect(started).toEqual({ url: ANTIGRAVITY_LOGIN_URL, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "agy"), args: ["acp", "--login"] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: ` ${ANTIGRAVITY_CODE} ` }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(await world.record.exits[0]).toBe(0);
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: ANTIGRAVITY_LOGIN_URL },
      { phase: "verifying" },
      { phase: "done" },
    ]);
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary });
    expect(agents.find((agent) => agent.name === "antigravity")).toMatchObject({ signedIn: true, identity: "person@example.com" });
    const { accounts } = await callMethod(world.daemon.socketPath, "account.list", {});
    expect(accounts.find((item) => item.id === "engine:antigravity")).toMatchObject({ kind: "subscription", engine: "antigravity", label: "Antigravity" });
    const listed = await run(["agent", "ls"], world.cli);
    expect(listed.stdout).toMatch(/antigravity {2}1\.0\.0-test {2}signed in {2}/);
    for (const text of storedText(world)) {
      expect(text).not.toContain(ANTIGRAVITY_CODE);
      expect(text).not.toContain("synthetic-access-token");
      expect(text).not.toContain("synthetic-refresh-token");
    }
  });

  it("reports unknown in maru agent ls when neither the token file nor ACP gives an auth state", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    const listed = await run(["agent", "ls"], world.cli);
    expect(listed.stdout).toMatch(/antigravity {2}1\.0\.0-test {2}sign-in unknown {2}/);
  });

  it("takes the full URL of the landing page as the code", async () => {
    expect(ANTIGRAVITY_LANDING_URL.length).toBeLessThan(2048);
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: ANTIGRAVITY_LANDING_URL }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
  });

  it("fails a wrong code in the CLI's words with the code redacted, and keeps a malformed code from the CLI", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    const malformed = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: "two words here" });
    expect(malformed).toEqual({ outcome: "failed", error: "that is not a sign-in code" });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: WRONG_CODE }, 60_000);
    const reason = "login failed: the authorization code [redacted] was not accepted";
    expect(finished).toEqual({ outcome: "failed", error: reason });
    expect(await world.record.exits[0]).toBe(1);
    expect(phases(world)).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: ANTIGRAVITY_LOGIN_URL },
      { phase: "verifying" },
      { phase: "failed", reason },
    ]);
    for (const text of storedText(world)) expect(text).not.toContain(WRONG_CODE);
    const again = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: ANTIGRAVITY_CODE });
    expect(again).toEqual({ outcome: "failed", error: "no Antigravity sign-in is open for this device; start again" });
  });

  it("redacts the code inside a pasted landing URL when the CLI echoes it", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    const landing = `https://example.com/callback?state=other-state&code=${encodeURIComponent(WRONG_CODE)}`;
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: landing }, 60_000);
    expect(finished).toEqual({ outcome: "failed", error: "login failed: the authorization code [redacted] was not accepted" });
    for (const text of storedText(world)) {
      expect(text).not.toContain(WRONG_CODE);
      expect(text).not.toContain(encodeURIComponent(WRONG_CODE));
    }
  });

  it("cancels an open sign-in, and refuses wait and key with a clear text", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    await expect(callMethod(world.daemon.socketPath, "account.signIn.wait", { id: world.primary, engine: "antigravity" })).rejects.toThrow(
      "the Antigravity sign-in finishes with account.signIn.code",
    );
    await expect(
      callMethod(world.daemon.socketPath, "account.signIn.key", { id: world.primary, engine: "antigravity", apiKey: "test-gemini-key" }),
    ).rejects.toThrow("Antigravity takes no key in Classify Server; start its sign-in with account.signIn and paste the code with account.signIn.code");
    expect(await callMethod(world.daemon.socketPath, "account.signIn.cancel", { id: world.primary, engine: "antigravity" })).toEqual({});
    expect(await world.record.exits[0]).toBe(143);
    expect(phases(world).at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });
  });

  it("names every path it checked when agy is missing, and signs in only on the primary", async () => {
    const missing = await bootCopilotWorld(false, "hang", "antigravity");
    const bin = join(missing.box, "bin");
    const error = await callMethod(missing.daemon.socketPath, "account.signIn", { id: missing.primary, engine: "antigravity" }).catch((caught: unknown) => caught);
    const message = error instanceof Error ? error.message : "";
    expect(message).toMatch(/^Antigravity isn't installed on this device\.\nChecked: /);
    for (const path of [
      join(bin, "agy"),
      "/usr/bin/agy",
      "/bin/agy",
      "~/.local/bin/agy",
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
      "~/.npm-global/bin/agy",
    ]) {
      expect(message).toContain(path);
    }
    expect(message).not.toContain(missing.home);
    expect(phases(missing)).toEqual([{ phase: "preparing" }, { phase: "failed", reason: message }]);
    await expect(callMethod(missing.daemon.socketPath, "account.signIn", { id: "dev-nowhere", engine: "antigravity" })).rejects.toThrow("no device dev-nowhere");
  });

  it("signs in a named Antigravity account with its own gemini dir and leaves the shared account alone", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    expect(await addAntigravity(world, "antigravity-1", "Antigravity 1")).toMatchObject({ id: "antigravity-1", status: "signed-out" });
    expect(await addAntigravity(world, "antigravity-2", "Antigravity 2")).toMatchObject({ id: "antigravity-2", status: "signed-out" });
    const folder = folderOf(world, "antigravity-2");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity", account: "antigravity-2" }, 30_000);
    expect(started).toEqual({ url: ANTIGRAVITY_LOGIN_URL, signIn: expect.stringMatching(/^sgn-/) as unknown });
    expect(world.record.spawned[0]).toMatchObject({ file: join(world.box, "bin", "agy"), args: ["acp", "--login", "--gemini-dir", folder] });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", account: "antigravity-2", code: ` ${ANTIGRAVITY_CODE} ` }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(await world.record.exits[0]).toBe(0);
    expect(phases(world, "antigravity-2")).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: ANTIGRAVITY_LOGIN_URL },
      { phase: "verifying" },
      { phase: "done" },
    ]);
    expect(phases(world, "engine:antigravity")).toEqual([]);
    expect(await accountById(world, "antigravity-2")).toMatchObject({ status: "signed-in", identity: "antigravity-2@example.com" });
    expect(await accountById(world, "antigravity-1")).toMatchObject({ status: "signed-out" });
    expect(existsSync(join(folder, "antigravity-cli", "antigravity-oauth-token"))).toBe(true);
    expect(existsSync(join(world.home, ".gemini", "antigravity-cli", "antigravity-oauth-token"))).toBe(false);
    const database = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME), { readOnly: true });
    const rows = ["events", "workers", "messages"].map((table) => JSON.stringify(database.prepare(`SELECT * FROM ${table}`).all()));
    database.close();
    const text = [readFileSync(join(world.fakeDir, "argv"), "utf8"), ...rows, JSON.stringify(world.frames), world.logs.join("")].join("\n");
    expect(text).not.toContain(ANTIGRAVITY_CODE);
    expect(text).not.toContain("synthetic-access-token");
    expect(text).not.toContain("synthetic-refresh-token");
  });

  it("targets the newest signed-out Antigravity account when an old client omits account", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    await addAntigravity(world, "antigravity-2", "Antigravity 2");
    const started = await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity" }, 30_000);
    expect(started).toEqual({ url: ANTIGRAVITY_LOGIN_URL, signIn: expect.stringMatching(/^sgn-/) as unknown });
    const folder = folderOf(world, "antigravity-2");
    expect(world.record.spawned[0]).toMatchObject({ args: ["acp", "--login", "--gemini-dir", folder] });
    expect(phases(world, "antigravity-2").at(-1)).toEqual({ phase: "waiting-for-code", url: ANTIGRAVITY_LOGIN_URL });
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", code: ANTIGRAVITY_CODE }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(world, "antigravity-2").at(-1)).toEqual({ phase: "done" });
    expect(await accountById(world, "antigravity-2")).toMatchObject({ status: "signed-in", identity: "antigravity-2@example.com" });
    expect(await accountById(world, "antigravity-1")).toMatchObject({ status: "signed-out" });
  });

  it("keeps pending sign-ins per account and cancels only the named one", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    await addAntigravity(world, "antigravity-2", "Antigravity 2");
    await addAntigravity(world, "antigravity-3", "Antigravity 3");
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity", account: "antigravity-2" }, 30_000);
    await callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity", account: "antigravity-3" }, 30_000);
    expect(world.record.spawned).toHaveLength(2);
    expect(await callMethod(world.daemon.socketPath, "account.signIn.cancel", { id: world.primary, engine: "antigravity", account: "antigravity-2" })).toEqual({});
    expect(await world.record.exits[0]).toBe(143);
    expect(phases(world, "antigravity-2").at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });
    expect(phases(world, "antigravity-3")).toEqual([
      { phase: "preparing" },
      { phase: "waiting-for-code", url: ANTIGRAVITY_LOGIN_URL },
    ]);
    const finished = await callMethod(world.daemon.socketPath, "account.signIn.code", { id: world.primary, engine: "antigravity", account: "antigravity-3", code: ANTIGRAVITY_CODE }, 60_000);
    expect(finished).toEqual({ outcome: "ok" });
    expect(phases(world, "antigravity-3").at(-1)).toEqual({ phase: "done" });
    expect(await accountById(world, "antigravity-3")).toMatchObject({ status: "signed-in", identity: "antigravity-3@example.com" });
    expect(await accountById(world, "antigravity-2")).toMatchObject({ status: "signed-out" });
  });

  it("refuses an unknown, wrong, or misplaced sign-in target account", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    world.services.db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES ('key-row', 'anthropic', 'api-key', 'Key', NULL, 'unknown', NULL, 'stale', NULL, NULL)",
    ).run();
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity", account: "antigravity-9" })).rejects.toThrow("no account antigravity-9");
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "antigravity", account: "key-row" })).rejects.toThrow("key-row is not an Antigravity account");
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine: "auggie", account: "antigravity-1" })).rejects.toThrow("account is only for Antigravity sign-in");
    await expect(callMethod(world.daemon.socketPath, "account.signIn.cancel", { id: world.primary, engine: "antigravity", account: "antigravity-9" })).rejects.toThrow("no account antigravity-9");
  });

  it("refuses a managed Antigravity account when agy has no --gemini-dir, and accepts it after an update", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    writeFileSync(join(world.fakeDir, "no-gemini-dir"), "");
    const refused = await run(["account", "add", "antigravity-2", "--engine", "antigravity"], world.cli);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("Update agy");
    expect(await accountById(world, "antigravity-2")).toBeUndefined();
    expect(existsSync(folderOf(world, "antigravity-2"))).toBe(false);
    rmSync(join(world.fakeDir, "no-gemini-dir"));
    const added = await run(["account", "add", "antigravity-2", "--engine", "antigravity"], world.cli);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("added antigravity-2");
    expect(existsSync(folderOf(world, "antigravity-2"))).toBe(true);
  });

  it("reads --gemini-dir from stderr when agy prints acp --help there", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    writeFileSync(join(world.fakeDir, "help-on-stderr"), "");
    writeFileSync(join(world.fakeDir, "no-gemini-dir"), "");
    const refused = await run(["account", "add", "antigravity-2", "--engine", "antigravity"], world.cli);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("Update agy");
    expect(await accountById(world, "antigravity-2")).toBeUndefined();
    expect(existsSync(folderOf(world, "antigravity-2"))).toBe(false);
    rmSync(join(world.fakeDir, "no-gemini-dir"));
    const added = await run(["account", "add", "antigravity-2", "--engine", "antigravity"], world.cli);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain("added antigravity-2");
    expect(await accountById(world, "antigravity-2")).toMatchObject({ id: "antigravity-2", status: "signed-out" });
    expect(existsSync(folderOf(world, "antigravity-2"))).toBe(true);
  });

  it("signs in and cancels a named Antigravity account from the CLI", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(world, "antigravity-1", "Antigravity 1");
    await addAntigravity(world, "antigravity-2", "Antigravity 2");
    const folder = folderOf(world, "antigravity-2");
    const prompts: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "antigravity", "--account", "antigravity-2"], {
      ...world.cli,
      open: () => false,
      stdinText: `${ANTIGRAVITY_CODE}\n`,
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Antigravity on primary\n" });
    expect(prompts.join("")).toContain(ANTIGRAVITY_LOGIN_URL);
    expect(world.record.spawned[0]).toMatchObject({ args: ["acp", "--login", "--gemini-dir", folder] });
    expect(await accountById(world, "antigravity-2")).toMatchObject({ status: "signed-in", identity: "antigravity-2@example.com" });
    expect(await accountById(world, "antigravity-1")).toMatchObject({ status: "signed-out" });

    const open = await bootCopilotWorld(true, "hang", "antigravity");
    await addAntigravity(open, "antigravity-1", "Antigravity 1");
    await addAntigravity(open, "antigravity-2", "Antigravity 2");
    await callMethod(open.daemon.socketPath, "account.signIn", { id: open.primary, engine: "antigravity", account: "antigravity-2" }, 30_000);
    const cancelled = await run(["account", "signin", "primary", "--engine", "antigravity", "--account", "antigravity-2", "--cancel"], open.cli);
    expect(cancelled).toMatchObject({ exitCode: 0, stdout: "cancelled primary\n" });
    expect(await open.record.exits[0]).toBe(143);
    expect(phases(open, "antigravity-2").at(-1)).toEqual({ phase: "failed", reason: "the sign-in was cancelled" });
  });

  it("signs in from maru account signin --engine antigravity with the code on stdin, and cancels with --cancel", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    const prompts: string[] = [];
    const result = await run(["account", "signin", "primary", "--engine", "antigravity"], {
      ...world.cli,
      open: () => false,
      stdinText: `${ANTIGRAVITY_CODE}\n`,
      stderr: (line) => prompts.push(line),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "signed in Antigravity on primary\n" });
    expect(prompts.join("")).toContain(ANTIGRAVITY_LOGIN_URL);
    expect(prompts.join("")).toContain("sign-in: waiting-for-code");
    expect(prompts.join("")).not.toContain(ANTIGRAVITY_CODE);
    expect(JSON.stringify(result)).not.toContain(ANTIGRAVITY_CODE);

    const open = await bootCopilotWorld(true, "hang", "antigravity");
    await callMethod(open.daemon.socketPath, "account.signIn", { id: open.primary, engine: "antigravity" }, 30_000);
    expect(await run(["account", "signin", "primary", "--engine", "antigravity", "--cancel"], open.cli)).toMatchObject({ exitCode: 0, stdout: "cancelled primary\n" });
    expect(await open.record.exits[0]).toBe(143);
  });
});
