import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { pipePty, type PipePtyRecord } from "../accounts/pipe-pty.test-util.js";
import { closeSignIns, setSignInSessionMs } from "../accounts/sign-in.js";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { ACP_ENGINES, type AcpEngineName } from "../engines/acp-engines.js";
import { FAKE_ACP_AGENT } from "../engines/acp-fake.test-util.js";
import { FAKE_DSH_AGENT, fakeDshCli } from "../engines/dsh-fake.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { roomyProbe } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

export const COPILOT_DEVICE_URL = "https://auth.example.com/login/device";
export const COPILOT_USER_CODE = "ABCD-1234";

export const KIRO_DEVICE_URL = "https://auth.example.com/device?user_code=WXYZ-5678";
export const KIRO_USER_CODE = "WXYZ-5678";

export const GROK_DEVICE_URL = "https://accounts.x.ai/oauth2/device?user_code=ABCD-1234";
export const GROK_USER_CODE = "ABCD-1234";

export const ANTIGRAVITY_LOGIN_URL = `https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test-client.example.com&code_challenge=test-challenge&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fexample.com%2Fcallback&response_type=code&scope=test-scope&state=${"s".repeat(520)}`;

function wrapSignInUrl(url: string): string {
  const lines: string[] = [];
  for (let index = 0; index < url.length; index += 70) lines.push(url.slice(index, index + 70));
  return lines.join("\n");
}
export const ANTIGRAVITY_CODE = "4/0Atest-authorization-code-0123456789";
export const ANTIGRAVITY_LANDING_URL = `https://example.com/callback?state=test-state&code=${encodeURIComponent(ANTIGRAVITY_CODE)}&scope=test-scope`;

export const AUGGIE_LOGIN_URL =
  "https://auth.augmentcode.com/authorize?response_type=code&client_id=auggie-cli-json-paste&code_challenge=test-challenge&code_challenge_method=S256&state=test-state";
export const AUGGIE_CODE = "test-auggie-code-0123456789";
export const AUGGIE_REPLY = { code: AUGGIE_CODE, state: "test-state", tenant_url: "https://tenant.example.com/" };

const PASTE_READER = `process.stdout.write(text);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  for (const character of chunk) {
    if (character === "\\r" || character === "\\n") return finish(line);
    line += character;
  }
});
process.stdin.on("end", () => finish(""));
`;

const JSON_PASTE_LOGIN = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const text = [
  "Using manual authentication flow.",
  "  ${AUGGIE_LOGIN_URL}",
  "Copy the entire JSON response and paste it below.",
  "",
].join("\\r\\n");
const code = ${JSON.stringify(AUGGIE_CODE)};
let line = "";
let ended = false;
const finish = (value) => {
  if (ended) return;
  ended = true;
  process.stdin.pause();
  writeFileSync(join(process.env.CLASSIFY_FAKE_DIR, "pasted"), value);
  process.stdout.write(value + "\\r\\n");
  let reply = null;
  try {
    reply = JSON.parse(value);
  } catch {
    reply = null;
  }
  if (reply === null || typeof reply !== "object") {
    process.stdout.write("Authentication failed: the response was not JSON\\r\\n");
    process.exit(1);
  }
  if (reply.code === code) process.exit(0);
  process.stdout.write("Authentication failed: the code " + reply.code + " was not accepted\\r\\n");
  process.exit(1);
};
${PASTE_READER}`;

const PASTE_LOGIN = `import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
const text = [
  "Open this link in a browser to log in with Google:",
  ${JSON.stringify(wrapSignInUrl(ANTIGRAVITY_LOGIN_URL))},
  "Then paste the authorization code, or the full URL of the page you land on, and press Enter:",
  "",
].join("\\r\\n");
const code = ${JSON.stringify(ANTIGRAVITY_CODE)};
const geminiAt = process.argv.indexOf("--gemini-dir");
const geminiDir = geminiAt >= 0 ? process.argv[geminiAt + 1] : null;
const tokenFile = JSON.stringify({
  token: {
    access_token: "synthetic-access-token",
    refresh_token: "synthetic-refresh-token",
    expiry: "2099-01-01T00:00:00.000000000Z",
  },
  id_token_email: geminiDir === null ? "person@example.com" : basename(geminiDir) + "@example.com",
});
let line = "";
let ended = false;
const finish = (value) => {
  if (ended) return;
  ended = true;
  process.stdin.pause();
  process.stdout.write(value + "\\r\\n");
  if (value.length === 0) {
    process.stdout.write("login cancelled: no authorization code was entered\\r\\n");
    process.exit(1);
  }
  if (value === code || value.includes("code=" + encodeURIComponent(code))) {
    const home = process.env.HOME;
    if (typeof home === "string" && home.length > 0) {
      const dir = join(geminiDir ?? join(home, ".gemini"), "antigravity-cli");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "antigravity-oauth-token"), tokenFile);
    }
    process.exit(0);
  }
  process.stdout.write("login failed: the authorization code " + value + " was not accepted\\r\\n");
  process.exit(1);
};
${PASTE_READER}`;

const COPILOT_DEVICE_OUTPUT = [
  "\\033[1mGitHub Copilot\\033[0m\\r\\nTo sign in, open https://auth.exam",
  "ple.com/login/device and enter the code ABCD-",
  "1234.\\r\\nWaiting for authorization...\\r\\n",
];

const DEVICE_OUTPUT: Readonly<Partial<Record<AcpEngineName, readonly string[]>>> = {
  kiro: [
    "\\033[2mKiro\\033[0m\\r\\nOpen this URL: https://auth.example.com/dev",
    "ice?user_code=WXYZ-5678\\r\\nCode: WXYZ-",
    "5678\\r\\nWaiting for authorization...\\r\\n",
  ],
  grok: [
    "To sign in, open this URL in your browser:\\r\\n  https://accounts.x.ai/oauth2/dev",
    "ice?user_code=ABCD-1234\\r\\n  (Could not open browser automatically \u2014 open the URL above manually.)\\r\\n",
    "Confirm this code in your browser:\\r\\n  ABCD-",
    "1234\\r\\nOnly continue with a code you requested. Don'\\''t share it with anyone.\\r\\nWaiting for authorization...\\r\\n",
  ],
};

function fakeCli(engine: AcpEngineName, agent: string): string {
  const entry = ACP_ENGINES[engine];
  const output = DEVICE_OUTPUT[engine] ?? COPILOT_DEVICE_OUTPUT;
  const device = output.map((chunk) => `printf '${chunk}'`).join("\n  sleep 0.1\n  ");
  const pasted = entry.signIn.pasteCodeArgs;
  const pasteArgs = pasted?.join(" ");
  const paste = pasteArgs === undefined ? "" : `case "$*" in\n  "${pasteArgs}"|"${pasteArgs} "*) exec "${process.execPath}" "$dir/fake-paste-login.mjs" "$@" ;;\nesac\n`;
  const account = engine === "antigravity" ? `if [ "$1" = "acp" ] && [ "$2" = "--help" ]; then
  if [ -f "$dir/no-gemini-dir" ]; then
    help="Usage: agy acp [--login]"
  else
    help="Usage: agy acp [--login] [--gemini-dir <dir>]"
  fi
  if [ -f "$dir/help-on-stderr" ]; then
    echo "$help" >&2
  else
    echo "$help"
  fi
  exit 0
fi
if [ "$1" = "acp" ] && [ "$2" = "--gemini-dir" ]; then exec "${process.execPath}" "${agent}"; fi
` : "";
  return `#!/bin/sh
dir="$CLASSIFY_FAKE_DIR"
echo "$@" >> "$dir/argv"
if [ "$1" = "--version" ]; then echo "1.0.0-test"; exit 0; fi
${account}if [ "$*" = "${entry.command.slice(1).join(" ")}" ]; then exec "${process.execPath}" "${agent}"; fi
${paste}if [ "$*" = "${(entry.signIn.deviceArgs ?? []).join(" ")}" ]; then
  mode=$(cat "$dir/mode")
  printf '%s' "\${NO_OPEN_BROWSER:-unset}" > "$dir/no-open-browser"
  ${device}
  case "$mode" in
    approve) sleep 0.3; : > "$dir/signed-in"; printf 'Signed in.\\r\\n'; exit 0 ;;
    unsigned) sleep 0.3; printf 'Signed in.\\r\\n'; exit 0 ;;
    deny) sleep 0.3; printf 'Error: the device code expired\\r\\n'; exit 1 ;;
    *) exec sleep 600 ;;
  esac
fi
echo "unexpected arguments" >&2
exit 2
`;
}

export interface CopilotWorld {
  readonly box: string;
  readonly fakeDir: string;
  readonly marks: string;
  readonly work: string;
  readonly home: string;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly record: PipePtyRecord;
  readonly logs: string[];
  readonly frames: EventFrame[];
  readonly cli: { readonly env: NodeJS.ProcessEnv; readonly home: string; readonly platform: "linux" };
  primary: string;
  daemon: RunningDaemon;
  services: Services;
}

const worlds: CopilotWorld[] = [];

export async function bootCopilotWorld(
  installed = true,
  mode = "hang",
  engine: AcpEngineName = "copilot",
  extra: Readonly<Record<string, string>> = {},
): Promise<CopilotWorld> {
  const entry = ACP_ENGINES[engine];
  const command = entry.command[0] ?? engine;
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  const fakeDir = join(box, "fake");
  const marks = join(box, "marks");
  const work = join(box, "work");
  const bin = join(box, "bin");
  for (const dir of [fakeDir, marks, work, bin]) mkdirSync(dir, { recursive: true });
  const agent = join(fakeDir, engine === "dsh" ? "fake-dsh-agent.mjs" : "fake-acp-agent.mjs");
  writeFileSync(agent, engine === "dsh" ? FAKE_DSH_AGENT : FAKE_ACP_AGENT);
  writeFileSync(join(fakeDir, "fake-paste-login.mjs"), entry.signIn.pasteCodeFormat === "json" ? JSON_PASTE_LOGIN : PASTE_LOGIN);
  writeFileSync(join(fakeDir, "mode"), mode);
  if (installed) {
    for (const name of new Set([command, entry.versionBin ?? command])) {
      writeFileSync(join(bin, name), engine === "dsh" ? fakeDshCli(agent) : fakeCli(engine, agent));
      chmodSync(join(bin, name), 0o755);
    }
  }
  const { home, dataDir } = tempHome();
  const runEnv: NodeJS.ProcessEnv = {
    PATH: `${bin}:${systemPath()}`,
    HOME: home,
    CLASSIFY_FAKE_DIR: fakeDir,
    ACP_FAKE_MARK: marks,
    ACP_FAKE_ENV: entry.signIn.tokenEnv ?? "",
    ACP_FAKE_AUTH: entry.authMethod ?? "",
    ACP_FAKE_SIGNED_IN: join(fakeDir, "signed-in"),
    ACP_FAKE_AGY: entry.replyEndsWithUsage === true ? "1" : "",
    ...extra,
  };
  const { spawnPty, record } = pipePty();
  const logs: string[] = [];
  const frames: EventFrame[] = [];
  const world = Object.assign(
    { box, fakeDir, marks, work, home, dataDir, runEnv, record, logs, frames, primary: "", cli: { env: { MARU_HOME: dataDir }, home, platform: "linux" as const } },
    await serve(home, dataDir, runEnv, logs, frames, spawnPty),
  );
  worlds.push(world);
  const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  world.primary = primary.id;
  await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-1", name: "Ada" });
  return world;
}

export async function restartCopilotWorld(world: CopilotWorld): Promise<void> {
  await world.daemon.close();
  const { spawnPty } = pipePty();
  Object.assign(world, await serve(world.home, world.dataDir, world.runEnv, world.logs, world.frames, spawnPty));
}

export async function closeCopilotWorlds(): Promise<void> {
  closeSignIns();
  setSignInSessionMs(null);
  for (const world of worlds.splice(0)) {
    await world.daemon.close();
    rmSync(world.box, { recursive: true, force: true });
  }
  removeTempHomes();
}

export async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function serve(
  home: string,
  dataDir: string,
  runEnv: NodeJS.ProcessEnv,
  logs: string[],
  frames: EventFrame[],
  spawnPty: ReturnType<typeof pipePty>["spawnPty"],
): Promise<{ daemon: RunningDaemon; services: Services }> {
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: (line) => logs.push(line),
    runEnv,
    probeCapacity: roomyProbe,
    workerWatchMs: 100,
    loadPty: () => Promise.resolve(spawnPty),
    ready: (services) => {
      held.services = services;
      services.hub.add({ device: "test-box", sentSeq: Number.MAX_SAFE_INTEGER, send: (frame) => frames.push(frame), close: () => undefined });
    },
  });
  if (held.services === undefined) throw new Error("the daemon did not hand over its services");
  return { daemon, services: held.services };
}
