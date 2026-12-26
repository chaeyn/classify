import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentCheckScript, parseAgentCheck } from "../agents/ssh.js";
import { ENGINES, engineRunner, readSignIn, readSignInDetail, type Runner } from "../engines/worker.js";
import {
  ANTIGRAVITY_AUTH_ARGS,
  ANTIGRAVITY_TOKEN_RELATIVE,
  antigravityAuthStdout,
  parseAntigravityAuthProbe,
  readAntigravityAccountAuth,
  readAntigravityAccountIdentity,
  readAntigravityAuth,
} from "./antigravity-auth.js";
import { antigravityHomePath, createAntigravityHome, setAntigravityHomesRoot } from "./antigravity-homes.js";

const NOW = Date.parse("2026-06-01T00:00:00.000Z");
const FUTURE = "2099-01-01T00:00:00.123456789Z";
const PAST = "2020-01-01T00:00:00.000000000Z";
const ACCESS = "synthetic-access-token";
const REFRESH = "synthetic-refresh-token";
const homes: string[] = [];

afterEach(() => {
  setAntigravityHomesRoot(null);
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "agy-auth-"));
  homes.push(dir);
  return dir;
}

function writeToken(dir: string, body: unknown): void {
  const path = join(dir, ...ANTIGRAVITY_TOKEN_RELATIVE.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
}

function token(expiry: string, refresh: string, email = "person@example.com"): unknown {
  return { token: { access_token: ACCESS, refresh_token: refresh, expiry }, id_token_email: email };
}

function writeFolderToken(folder: string, body: unknown): string {
  const path = join(folder, "antigravity-cli", "antigravity-oauth-token");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

function fakeAgy(dir: string, error: { code: number; message: string } | null) {
  const script = join(dir, "agy.mjs");
  const trace = join(dir, "acp-trace");
  writeFileSync(join(dir, "agy"), '#!/bin/sh\nexec "$TEST_NODE" "$TEST_AGY" "$@"\n', { mode: 0o755 });
  writeFileSync(script, `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const error = ${JSON.stringify(error)};
const trace = process.env.TEST_AGY_TRACE;
appendFileSync(trace, process.argv.slice(2).join(" ") + "\\n");
if (process.argv.slice(2).join(" ") !== "acp --stdio") process.exit(2);

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  appendFileSync(trace, method + "\\n");
  if (id === undefined) return;
  const reply =
    method === "initialize" ? { result: { protocolVersion: 1, agentCapabilities: {} } } :
    method === "session/new" ? (error ? { error } : { result: { sessionId: "synthetic-session" } }) :
    { error: { code: -32601, message: "Unexpected request" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\\n");
});
`);
  return {
    trace,
    env: { HOME: dir, PATH: dir, TEST_NODE: process.execPath, TEST_AGY: script, TEST_AGY_TRACE: trace },
  };
}

describe("Antigravity token file", () => {
  it("reads a future expiry as signed in and keeps the token out of the probe", () => {
    const dir = home();
    writeToken(dir, token(FUTURE, REFRESH));
    expect(readAntigravityAuth(dir, NOW)).toEqual({ state: "signed-in", identity: "person@example.com" });
    const stdout = antigravityAuthStdout(dir);
    expect(stdout).not.toContain(ACCESS);
    expect(stdout).not.toContain(REFRESH);
    expect(parseAntigravityAuthProbe(stdout, NOW)).toEqual({ state: "signed-in", identity: "person@example.com" });
  });

  it("reports signed out when the file is missing, garbage, or expired without a refresh token", () => {
    const missing = home();
    expect(readAntigravityAuth(missing, NOW)).toEqual({ state: "signed-out", identity: null });
    expect(parseAntigravityAuthProbe(antigravityAuthStdout(missing), NOW).state).toBe("signed-out");

    const garbage = home();
    writeToken(garbage, "not-json");
    expect(readAntigravityAuth(garbage, NOW).state).toBe("signed-out");

    const expired = home();
    writeToken(expired, token(PAST, ""));
    expect(readAntigravityAuth(expired, NOW)).toEqual({ state: "signed-out", identity: null });
  });

  it("stays signed in when the access token expired and a refresh token is present", () => {
    const dir = home();
    writeToken(dir, token(PAST, REFRESH, "not an email"));
    expect(readAntigravityAuth(dir, NOW)).toEqual({ state: "signed-in", identity: null });
    expect(antigravityAuthStdout(dir)).not.toContain(REFRESH);

    const longEmail = home();
    writeToken(longEmail, token(FUTURE, REFRESH, `${"a".repeat(64)}@${"b".repeat(180)}.example`));
    expect(readAntigravityAuth(longEmail, NOW)).toEqual({ state: "signed-in", identity: null });
  });

  it("leaves the state unknown when the probe does not answer", async () => {
    const run: Runner = () => Promise.resolve({ code: null, stdout: "" });
    expect(await readSignIn(ENGINES.antigravity, run)).toBe("unknown");
    expect(await readSignInDetail(ENGINES.antigravity, run)).toEqual({ state: "unknown", identity: null });
    expect(parseAntigravityAuthProbe("")).toEqual({ state: "unknown", identity: null });
  });

  it("reads the file from HOME without running agy", async () => {
    const dir = home();
    const agy = fakeAgy(dir, null);
    writeToken(dir, token(FUTURE, REFRESH));
    const reading = await readSignInDetail(ENGINES.antigravity, engineRunner(agy.env), NOW);
    expect(reading).toEqual({ state: "signed-in", identity: "person@example.com" });
    expect(existsSync(agy.trace)).toBe(false);
  });

  it("prints signed in over the ssh probe and never the token", () => {
    const dir = home();
    writeToken(dir, token(FUTURE, REFRESH));
    const script = agentCheckScript("agy", ANTIGRAVITY_AUTH_ARGS);
    expect(script).not.toContain("agy classify-auth-file");
    expect(script).toContain(ANTIGRAVITY_TOKEN_RELATIVE);
    const ran = spawnSync("sh", ["-c", script], { env: { HOME: dir, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    expect(ran.status).toBe(0);
    expect(ran.stdout).not.toContain(ACCESS);
    expect(ran.stdout).not.toContain(REFRESH);
    const parsed = parseAgentCheck(ran.stdout, "agy");
    expect(parsed?.code).toBe(0);
    expect(parseAntigravityAuthProbe(parsed?.stdout ?? "", NOW)).toEqual({ state: "signed-in", identity: "person@example.com" });

    const empty = home();
    const signedOut = spawnSync("sh", ["-c", script], { env: { HOME: empty, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    const out = parseAgentCheck(signedOut.stdout, "agy");
    expect(parseAntigravityAuthProbe(out?.stdout ?? "", NOW).state).toBe("signed-out");
  });
});

describe("Antigravity account tokens", () => {
  it("reads a managed account from its own folder and never falls back to the default HOME token", async () => {
    const base = home();
    const env = { HOME: base };
    setAntigravityHomesRoot(join(base, "data"));
    writeToken(base, token(FUTURE, REFRESH, "default@example.com"));

    expect(readAntigravityAccountAuth("shared", env, NOW)).toEqual({ state: "signed-in", identity: "default@example.com" });

    await createAntigravityHome("managed");
    const folder = antigravityHomePath("managed") ?? "";
    expect(readAntigravityAccountAuth("managed", env, NOW)).toEqual({ state: "signed-out", identity: null });
    expect(readAntigravityAccountIdentity("managed", env, NOW)).toBeNull();

    const path = writeFolderToken(folder, token(FUTURE, REFRESH, "second@example.com"));
    chmodSync(path, 0o644);
    expect(readAntigravityAccountAuth("managed", env, NOW)).toEqual({ state: "signed-in", identity: "second@example.com" });
    expect(readAntigravityAccountIdentity("managed", env, NOW)).toBe("second@example.com");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("Antigravity ACP auth fallback", () => {
  it.each([
    { error: null, state: "signed-in" },
    { error: { code: -32000, message: "Authentication required" }, state: "signed-out" },
    { error: { code: -32000, message: "Workspace unavailable" }, state: "unknown" },
  ])("reports $state without sending a prompt", async ({ error, state }) => {
    const agy = fakeAgy(home(), error);
    const reading = await readSignInDetail(ENGINES.antigravity, engineRunner(agy.env), NOW);
    expect(reading).toEqual({ state, identity: null });
    expect(readFileSync(agy.trace, "utf8")).toBe("acp --stdio\ninitialize\nsession/new\n");
  });
});
