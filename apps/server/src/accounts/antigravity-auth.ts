import { chmodSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FILE_MODE } from "../daemon/paths.js";
import { acpSessionState } from "../engines/acp-session-probe.js";
import { resolveEngine, withBinDir, type EngineBinary } from "../engines/resolve.js";
import { ANTIGRAVITY_GEMINI_DIR_ENV, antigravityTokenIn, antigravityTokenPath } from "./antigravity-homes.js";

export const ANTIGRAVITY_AUTH_ARGS = ["classify-auth-file"] as const;

export const ANTIGRAVITY_TOKEN_RELATIVE = ".gemini/antigravity-cli/antigravity-oauth-token";

const TOKEN_BYTES = 16_384;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const EXPIRY = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?Z$/;

interface AntigravityAuth {
  readonly state: "signed-in" | "signed-out";
  readonly identity: string | null;
}

interface AntigravityAuthReading {
  readonly state: "signed-in" | "signed-out" | "unknown";
  readonly identity: string | null;
}

export function isAntigravityAuthProbe(bin: string, args: readonly string[]): boolean {
  return bin === "agy" && args.length === ANTIGRAVITY_AUTH_ARGS.length && args.every((arg, index) => arg === ANTIGRAVITY_AUTH_ARGS[index]);
}

export function readAntigravityAuth(home: string, now = Date.now()): AntigravityAuth {
  return authFromText(readTokenText(home), now);
}

export function readAntigravityAccountAuth(accountId: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): AntigravityAuth {
  return authFromText(readTokenTextAt(accountTokenPath(accountId, env)), now);
}

export function readAntigravityAccountIdentity(accountId: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): string | null {
  return readAntigravityAccountAuth(accountId, env, now).identity;
}

export function antigravityAuthStdout(home: string): string {
  return formatProbe(probeFields(readTokenText(home)));
}

export async function antigravityLocalAuthStdout(engine: EngineBinary, env: NodeJS.ProcessEnv, dataDir?: string): Promise<string> {
  const fields = probeFields(readTokenTextForEnv(env));
  if (authFromParts(fields, Date.now()).state === "signed-in") return formatProbe(fields);
  try {
    const located = await resolveEngine(engine, env);
    if (!located.found) return formatProbe(fields);
    const state = await acpSessionState(located.path, ["acp", "--stdio"], withBinDir(env, located.path), "Antigravity", dataDir);
    return `state ${state}\n`;
  } catch {
    return "state unknown\n";
  }
}

export function parseAntigravityAuthProbe(stdout: string, now = Date.now()): AntigravityAuthReading {
  const state = /^state (signed-in|signed-out|unknown)$/.exec(stdout.trim())?.[1];
  if (state === "signed-in" || state === "signed-out" || state === "unknown") return { state, identity: null };
  const fields = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const match = /^(expiry|refresh|email) (\S+)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], match[2]);
  }
  if (!fields.has("expiry") || !fields.has("refresh")) return { state: "unknown", identity: null };
  const expiry = fields.get("expiry");
  const email = fields.get("email");
  return authFromParts(
    {
      expiry: expiry === undefined || expiry === "-" ? null : expiry,
      refresh: fields.get("refresh") === "yes",
      email: email === undefined || email === "-" ? null : emailOf(email),
    },
    now,
  );
}

export function antigravityRemoteProbeScript(): string {
  const file = `"$HOME"/${ANTIGRAVITY_TOKEN_RELATIVE.split("/").map((part) => part).join("/")}`;
  return `expiry=-
refresh=no
email=-
_classify_agy_token=${file}
if [ -f "$_classify_agy_token" ]; then
  _classify_agy_chunk=$(head -c ${String(TOKEN_BYTES)} "$_classify_agy_token" 2>/dev/null || true)
  _classify_agy_expiry=$(printf '%s' "$_classify_agy_chunk" | sed -n 's/.*"expiry" *: *"\\([^"]*\\)".*/\\1/p' | head -n 1)
  _classify_agy_refresh=$(printf '%s' "$_classify_agy_chunk" | sed -n 's/.*"refresh_token" *: *"\\([^"]*\\)".*/\\1/p' | head -n 1)
  _classify_agy_email=$(printf '%s' "$_classify_agy_chunk" | sed -n 's/.*"id_token_email" *: *"\\([^"]*\\)".*/\\1/p' | head -n 1)
  case "$_classify_agy_expiry" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]*) expiry=$_classify_agy_expiry ;;
  esac
  if [ -n "$_classify_agy_refresh" ]; then refresh=yes; fi
  case "$_classify_agy_email" in
    *[!A-Za-z0-9._%+-@]*) ;;
    ?*@?*.?*) email=$_classify_agy_email ;;
  esac
  unset _classify_agy_chunk _classify_agy_expiry _classify_agy_refresh _classify_agy_email
fi
unset _classify_agy_token
printf 'expiry %s\\nrefresh %s\\nemail %s\\n' "$expiry" "$refresh" "$email"
echo "classify-agent 0"
`;
}

function readTokenText(home: string): string | null {
  if (home.length === 0) return null;
  return readTokenTextAt(join(home, ...ANTIGRAVITY_TOKEN_RELATIVE.split("/")));
}

function readTokenTextForEnv(env: NodeJS.ProcessEnv): string | null {
  const override = env[ANTIGRAVITY_GEMINI_DIR_ENV]?.trim();
  if (override !== undefined && override.length > 0) return readTokenTextAt(antigravityTokenIn(override));
  return readTokenText(env.HOME ?? "");
}

function readTokenTextAt(path: string): string | null {
  try {
    const stat = statSync(path);
    if ((stat.mode & 0o077) !== 0) chmodSync(path, FILE_MODE);
    if (stat.size > TOKEN_BYTES) return null;
    const bytes = readFileSync(path);
    if (bytes.length > TOKEN_BYTES) return null;
    return bytes.toString("utf8");
  } catch {
    return null;
  }
}

function accountTokenPath(accountId: string, env: NodeJS.ProcessEnv): string {
  const override = env[ANTIGRAVITY_GEMINI_DIR_ENV]?.trim();
  if (override !== undefined && override.length > 0) return antigravityTokenIn(override);
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  return antigravityTokenPath(accountId, home);
}

interface ProbeFields {
  readonly expiry: string | null;
  readonly refresh: boolean;
  readonly email: string | null;
}

function probeFields(text: string | null): ProbeFields {
  if (text === null) return { expiry: null, refresh: false, email: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { expiry: null, refresh: false, email: null };
  }
  if (!isRecord(parsed)) return { expiry: null, refresh: false, email: null };
  const token = isRecord(parsed.token) ? parsed.token : {};
  const refresh = typeof token.refresh_token === "string" && token.refresh_token.length > 0;
  return {
    expiry: typeof token.expiry === "string" && EXPIRY.test(token.expiry) ? token.expiry : null,
    refresh,
    email: typeof parsed.id_token_email === "string" ? emailOf(parsed.id_token_email) : null,
  };
}

function formatProbe(fields: ProbeFields): string {
  return `expiry ${fields.expiry ?? "-"}\nrefresh ${fields.refresh ? "yes" : "no"}\nemail ${fields.email ?? "-"}\n`;
}

function authFromText(text: string | null, now: number): AntigravityAuth {
  return authFromParts(probeFields(text), now);
}

function authFromParts(fields: ProbeFields, now: number): AntigravityAuth {
  const fresh = fields.expiry !== null && expiryInFuture(fields.expiry, now);
  const signedIn = fresh || fields.refresh;
  return { state: signedIn ? "signed-in" : "signed-out", identity: signedIn ? fields.email : null };
}

function expiryInFuture(expiry: string, now: number): boolean {
  const match = EXPIRY.exec(expiry);
  if (match?.[1] === undefined) return false;
  const fraction = match[2] === undefined ? "" : `.${match[2].slice(1, 4).padEnd(3, "0")}`;
  const parsed = Date.parse(`${match[1]}${fraction}Z`);
  return !Number.isNaN(parsed) && parsed > now;
}

function emailOf(value: string): string | null {
  const email = value.trim();
  if (email.length > 200 || !EMAIL.test(email)) return null;
  return email;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
