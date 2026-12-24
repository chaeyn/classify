import { shellQuote } from "@chaeyn/classify-runner";
import { remoteAgentPathPrelude } from "../engines/acp-transport.js";
import type { SshScript } from "../agents/ssh.js";
import { ANTIGRAVITY_QUOTA_URL, type UsageDeps } from "./read.js";

const MARK = "CLASSIFY_USAGE";
const FRAME = "classify-usage";

const GROK_CLIENTS = ["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828", "https://accounts.x.ai/sign-in"] as const;
const GROK_CUSTOM_ENV = [
  "GROK_OIDC_ISSUER",
  "GROK_OIDC_CLIENT_ID",
  "GROK_OAUTH2_ISSUER",
  "GROK_OAUTH2_CLIENT_ID",
  "GROK_OAUTH2_PRINCIPAL_TYPE",
  "GROK_OAUTH2_PRINCIPAL_ID",
  "GROK_AUTH_PROVIDER_COMMAND",
  "GROK_LOCAL_AUTH",
  "GROK_CLI_CHAT_PROXY_BASE_URL",
  "GROK_MODELS_BASE_URL",
  "GROK_CONFIG",
  "GROK_CONFIG_PATH",
] as const;

type UsageFrame =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "signed-out" }
  | { readonly kind: "privacy" }
  | { readonly kind: "failed" };

export function parseUsageFrame(stdout: string): UsageFrame {
  const text = stdout.replace(/^\uFEFF/, "");
  const split = text.indexOf("\n");
  const head = (split < 0 ? text : text.slice(0, split)).trim();
  const body = split < 0 ? "" : text.slice(split + 1);
  if (head === `${FRAME} signed-out`) return { kind: "signed-out" };
  if (head === `${FRAME} privacy`) return { kind: "privacy" };
  if (head !== `${FRAME} 0`) return { kind: "failed" };
  try {
    return { kind: "json", value: JSON.parse(body) as unknown };
  } catch {
    return { kind: "failed" };
  }
}

export function usageLocateScript(bin: string): string {
  return `${remoteAgentPathPrelude()}\ncommand -v ${shellQuote(bin)} || true\n`;
}

function usageExecScript(path: string, args: readonly string[]): string {
  return `${remoteAgentPathPrelude()}\n${[path, ...args].map(shellQuote).join(" ")}\n`;
}

export function grokBillingScript(): string {
  return nodeProgram(grokSource());
}

export function antigravityQuotaScript(bin: string): string {
  return nodeProgram(antigravitySource(), `CLASSIFY_BIN=${shellQuote(bin)}\nexport CLASSIFY_BIN\n`);
}

export function codexLimitsScript(bin: string): string {
  return nodeProgram(codexSource(), `CLASSIFY_BIN=${shellQuote(bin)}\nexport CLASSIFY_BIN\n`);
}

export function sshUsageDeps(host: string, run: SshScript, now: () => Date): UsageDeps {
  return {
    now,
    locate: async (bin) => {
      const result = await run(host, usageLocateScript(bin));
      if (!result.ok) throw new Error("the command failed");
      const path = result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .at(-1) ?? "";
      if (path.length === 0 || path.includes("\0")) return null;
      return path;
    },
    exec: async (path, args) => {
      const result = await run(host, usageExecScript(path, args));
      if (!result.ok) throw new Error("the command failed");
      return result.stdout;
    },
    codexRateLimits: async (path) => {
      const frame = await framed(run, host, codexLimitsScript(path));
      if (frame.kind !== "json") throw new Error("codex refused the rate limit read");
      return frame.value;
    },
    claudeControl: () => Promise.resolve(null),
    grokBilling: async () => {
      const frame = await framed(run, host, grokBillingScript());
      if (frame.kind === "privacy") throw new Error("privacy mode");
      if (frame.kind !== "json") throw new Error("not signed in");
      return frame.value;
    },
    antigravityQuota: async (path) => {
      const frame = await framed(run, host, antigravityQuotaScript(path));
      if (frame.kind === "signed-out") throw new Error("not signed in");
      if (frame.kind !== "json") throw new Error("the usage request failed");
      return frame.value;
    },
  };
}

export function usageNodeSource(script: string): string | null {
  const start = script.indexOf(`node <<'${MARK}'\n`);
  const end = script.lastIndexOf(`\n${MARK}\n`);
  if (start < 0 || end < start) return null;
  return script.slice(start + `node <<'${MARK}'\n`.length, end);
}

function nodeProgram(source: string, prefix = ""): string {
  return `${remoteAgentPathPrelude()}\n${prefix}node <<'${MARK}'\n${source.trim()}\n${MARK}\n`;
}

async function framed(run: SshScript, host: string, script: string): Promise<UsageFrame> {
  const result = await run(host, script);
  if (!result.ok) return { kind: "failed" };
  return parseUsageFrame(result.stdout);
}

function grokSource(): string {
  return String.raw`
const fs = require("node:fs");
const https = require("node:https");
const clients = ${JSON.stringify(GROK_CLIENTS)};
const customEnv = ${JSON.stringify(GROK_CUSTOM_ENV)};
const customFile = /^\s*(?:\[\[?\s*)?["']?(?:auth|grok_com_config|endpoints)["']?\s*[.\]=]/m;
let done = false;
function finish(status, body) {
  if (done) return;
  done = true;
  process.stdout.write("${FRAME} " + status + "\n" + (body || ""), () => process.exit(0));
}
function read(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.length > 1000000 ? null : text;
  } catch {
    return null;
  }
}
function custom(file) {
  const text = read(file);
  return text !== null && customFile.test(text);
}
function main() {
  const env = process.env;
  if ((env.XAI_API_KEY || "").trim()) { finish("signed-out", ""); return; }
  if (customEnv.some((name) => (env[name] || "").trim())) { finish("signed-out", ""); return; }
  const home = (env.HOME || env.USERPROFILE || "").trim();
  const base = (env.GROK_HOME || "").trim() || (home ? home + "/.grok" : "");
  if (base && ["config.toml", "managed_config.toml", "requirements.toml"].some((name) => custom(base + "/" + name))) {
    finish("signed-out", "");
    return;
  }
  if (["managed_config.toml", "requirements.toml"].some((name) => custom("/etc/grok/" + name))) {
    finish("signed-out", "");
    return;
  }
  const raw = (env.GROK_AUTH || "").trim() || (base ? read(base + "/auth.json") : null);
  if (!raw) { finish("signed-out", ""); return; }
  let root;
  try { root = JSON.parse(raw); } catch { finish("signed-out", ""); return; }
  let key = "";
  for (const client of clients) {
    const entry = root && root[client];
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.auth_mode === "api_key") continue;
    if (typeof entry.key === "string" && entry.key.trim()) { key = entry.key.trim(); break; }
  }
  if (!key) { finish("signed-out", ""); return; }
  const req = https.request("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
    method: "GET",
    headers: { accept: "application/json", authorization: "Bearer " + key },
  }, (res) => {
    const chunks = [];
    let size = 0;
    res.on("data", (chunk) => {
      size += chunk.length;
      if (size <= 1000000) chunks.push(chunk);
    });
    res.on("end", () => {
      if (size > 1000000) { finish("failed", ""); return; }
      const body = Buffer.concat(chunks).toString("utf8");
      if (res.statusCode === 403 && body.includes("WKE=privacy-mode:")) { finish("privacy", ""); return; }
      if (res.statusCode !== 200) { finish("failed", ""); return; }
      finish("0", body);
    });
  });
  req.on("error", () => finish("failed", ""));
  req.setTimeout(15000, () => { req.destroy(); finish("failed", ""); });
  req.end();
}
main();
`;
}

function antigravitySource(): string {
  return String.raw`
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
let done = false;
function finish(status, body) {
  if (done) return;
  done = true;
  process.stdout.write("${FRAME} " + status + "\n" + (body || ""), () => process.exit(0));
}
function main() {
  const home = (process.env.HOME || process.env.USERPROFILE || os.homedir() || "").trim();
  let raw = "";
  try { raw = fs.readFileSync(path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"); } catch { finish("signed-out", ""); return; }
  if (!raw || raw.length > 1000000) { finish("signed-out", ""); return; }
  let token = "";
  let expiry = NaN;
  try {
    const parsed = JSON.parse(raw);
    const entry = parsed && parsed.token;
    if (entry && typeof entry.access_token === "string") token = entry.access_token.trim();
    if (entry && typeof entry.expiry === "string") expiry = Date.parse(entry.expiry);
  } catch { finish("signed-out", ""); return; }
  if (!token || !Number.isFinite(expiry) || expiry - 60000 <= Date.now()) { finish("signed-out", ""); return; }
  const bin = process.env.CLASSIFY_BIN || "";
  if (!bin) { finish("failed", ""); return; }
  execFile(bin, ["--version"], { timeout: 15000 }, (error, stdout) => {
    const match = error ? null : /^\s*v?(\d{1,4}\.\d{1,4}\.\d{1,6})\s*$/m.exec(String(stdout));
    if (!match) { finish("failed", ""); return; }
    const req = https.request(${JSON.stringify(ANTIGRAVITY_QUOTA_URL)}, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "antigravity/cli/" + match[1],
        authorization: "Bearer " + token,
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size <= 1000000) chunks.push(chunk);
      });
      res.on("end", () => {
        if (size > 1000000 || res.statusCode !== 200) { finish("failed", ""); return; }
        finish("0", Buffer.concat(chunks).toString("utf8"));
      });
    });
    req.on("error", () => finish("failed", ""));
    req.setTimeout(15000, () => { req.destroy(); finish("failed", ""); });
    req.end("{}");
  });
}
main();
`;
}

function codexSource(): string {
  return String.raw`
const { spawn } = require("node:child_process");
const requests = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "classify", version: "0" } } },
  { jsonrpc: "2.0", method: "initialized" },
  { jsonrpc: "2.0", id: 2, method: "account/rateLimits/read", params: null },
];
let done = false;
let child = null;
function finish(status, body) {
  if (done) return;
  done = true;
  process.stdout.write("${FRAME} " + status + "\n" + (body || ""), () => {
    if (child) {
      try { child.kill(); } catch { /* already gone */ }
    }
    process.exit(0);
  });
}
function main() {
  const bin = process.env.CLASSIFY_BIN || "";
  if (!bin) { finish("failed", ""); return; }
  child = spawn(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
  const timer = setTimeout(() => finish("failed", ""), 40000);
  let pending = "";
  function take(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || msg.id !== 2) return;
    clearTimeout(timer);
    if (msg.error) { finish("failed", ""); return; }
    finish("0", JSON.stringify(msg.result ?? null));
  }
  child.stdout.on("data", (chunk) => {
    pending += chunk.toString("utf8");
    let nl = pending.indexOf("\n");
    while (nl >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (line) take(line);
      nl = pending.indexOf("\n");
    }
  });
  child.on("error", () => { clearTimeout(timer); finish("failed", ""); });
  child.on("exit", () => { clearTimeout(timer); setTimeout(() => finish("failed", ""), 30); });
  child.stdin.write(requests.map((item) => JSON.stringify(item)).join("\n") + "\n");
}
main();
`;
}
