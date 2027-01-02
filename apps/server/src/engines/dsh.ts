import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { yaml } from "../lazy/yaml.js";

export const DSH_VERSION = "0.4.0-rc.2";
const DSH_PACKAGE = "@deepseek-ai/dsh";
const DSH_NODE_RANGE = "^24.22.3 || >=26.13.1";
export const DSH_PROFILE = "classify-acp";
export const DSH_API_KEY_ENV = "CLASSIFY_DSH_API_KEY";
export const DSH_PERMISSION_ENV = "DSH_PERMISSION_MODE";
export const DSH_FULL_ACCESS_MODE = "danger-full-access";
export const DSH_HOME_ENV = "DSH_HOME";
export const DSH_AGENTS_HOME_ENV = "DSH_AGENTS_HOME";
export const DSH_TELEMETRY_ENV = "DSH_TELEMETRY_DISABLED";
export const DSH_PRIMARY_ONLY_REASON = "DeepSeek Harness runs only on the main device for now.";

const DSH_APIS: Readonly<Record<string, string>> = {
  messages: "anthropic-messages",
  responses: "openai-responses",
  "chat-completions": "openai-completions",
};

const DSH_THINKING_LEVELS: ReadonlySet<string> = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const NETWORK_OFF_PATCH = [
  { id: "session-log-deepseek", config: { enabled: false } },
  { id: "plugin-package-inventory-deepseek", config: { enabled: false } },
  { id: "session-telemetry-otel", disabled: true },
  { id: "tool-web", disabled: true },
];

function dshVersionDir(dataDir: string): string {
  return join(dataDir, "agents", "dsh", DSH_VERSION);
}

export function dshHomePath(dataDir: string): string {
  return join(dshVersionDir(dataDir), "home");
}

export function dshAgentsHomePath(dataDir: string): string {
  return join(dshVersionDir(dataDir), "agents-home");
}

export function dshProfileDir(home: string): string {
  return join(home, "profiles", DSH_PROFILE);
}

export function dshSessionsRoot(home: string): string {
  return join(home, "sessions");
}

export function dshSessionDirectoryName(sessionId: string): string {
  if (sessionId === ".") return "~002E";
  if (sessionId === "..") return "~002E~002E";
  let out = "";
  for (let index = 0; index < sessionId.length; index += 1) {
    const code = sessionId.charCodeAt(index);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

export function dshProviderId(accountId: string): string {
  return `classify-${accountId}`;
}

export function dshApiForWire(wire: string): string | null {
  return DSH_APIS[wire] ?? null;
}

const OPENGATEWAY_ORIGIN = "https://apis.opengateway.ai";

export type DshRoute = { readonly wire: string; readonly baseUrl: string };

export function dshRoute(account: { readonly wire: string; readonly baseUrl: string; readonly bearer?: boolean }): DshRoute {
  if (account.wire !== "messages" || account.bearer !== true) return { wire: account.wire, baseUrl: account.baseUrl };
  if (URL.canParse(account.baseUrl) && new URL(account.baseUrl).origin === OPENGATEWAY_ORIGIN) {
    return { wire: "chat-completions", baseUrl: `${OPENGATEWAY_ORIGIN}/v1` };
  }
  throw new Error(
    "DeepSeek Harness cannot send bearer authorization to this Anthropic-format gateway. Add the gateway as an OpenAI-compatible account and use that account.",
  );
}

export function dshBaseUrl(api: string, baseUrl: string): string {
  const root = baseUrl.replace(/\/+$/, "");
  return api === "anthropic-messages" ? root.replace(/\/v1$/, "") : root;
}

export function dshNodeProblem(nodeVersion: string): string | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(nodeVersion.trim());
  if (match === null) return `DeepSeek Harness ${DSH_VERSION} needs Node.js ${DSH_NODE_RANGE}.`;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const supported =
    (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    major > 26 ||
    (major === 26 && (minor > 13 || (minor === 13 && patch >= 1)));
  if (supported) return null;
  return `DeepSeek Harness ${DSH_VERSION} needs Node.js ${DSH_NODE_RANGE}; this server runs Node.js ${nodeVersion}.`;
}

export function dshVersionProblem(version: string | null, nodeVersion: string, installCommand: string): string | null {
  const node = dshNodeProblem(nodeVersion);
  if (node !== null) return node;
  if (version === null || version.trim().length === 0) {
    return `DeepSeek Harness ${DSH_VERSION} is needed, but dsh --version did not report its version.`;
  }
  if (version.trim() !== DSH_VERSION) {
    return `DeepSeek Harness ${version.trim()} is installed, but Classify needs ${DSH_VERSION}. Install it with ${installCommand}.`;
  }
  return null;
}

export function dshReasoningEfforts(efforts: readonly string[]): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const effort of efforts) {
    if (DSH_THINKING_LEVELS.has(effort)) result[effort] = effort;
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

export function dshModelCompat(api: string, modelId: string): Record<string, string> | undefined {
  if (api === "openai-completions" && modelId.toLowerCase().includes("deepseek")) {
    return { thinkingFormat: "deepseek" };
  }
  return undefined;
}

export type DshPatchModel = {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly reasoningEfforts?: Readonly<Record<string, string>>;
  readonly compat?: Readonly<Record<string, string>>;
};

export type DshPatchInput = {
  readonly accountId: string;
  readonly wire: string;
  readonly baseUrl: string;
  readonly models: readonly DshPatchModel[];
  readonly model: string;
};

function dshPatch(input: DshPatchInput): readonly unknown[] {
  const api = dshApiForWire(input.wire);
  if (api === null) throw new Error(`the account wire ${input.wire} is not supported by DeepSeek Harness`);
  const provider = dshProviderId(input.accountId);
  return [
    {
      insert: [
        {
          id: "classify-dsh-provider",
          name: `${DSH_PACKAGE}-llm-pi-ai/provider`,
          config: {
            provider,
            displayName: "Classify",
            apiKeyEnv: DSH_API_KEY_ENV,
            api,
            baseURL: dshBaseUrl(api, input.baseUrl),
            models: input.models.map((model) => ({
              id: model.id,
              ...(model.name === undefined || model.name === model.id ? {} : { name: model.name }),
              ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
              ...(model.reasoningEfforts === undefined ? {} : { reasoningEfforts: model.reasoningEfforts }),
              ...(model.compat === undefined ? {} : { compat: model.compat }),
            })),
          },
        },
      ],
    },
    { id: "acp", config: { provider, model: input.model } },
  ];
}

export function dshPatchYaml(input: DshPatchInput): string {
  return yaml().stringify(dshPatch(input));
}

export function networkOffProfilePatch(): string {
  return yaml().stringify(NETWORK_OFF_PATCH);
}

async function writePrivateFile(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await chmod(temporary, 0o600);
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  await chmod(path, 0o600);
}

export async function writeDshPatchFile(runDir: string, content: string): Promise<string> {
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  await chmod(runDir, 0o700);
  const path = join(runDir, "dsh.patch.yml");
  await writePrivateFile(path, content);
  return path;
}

type DshSeedResult = { readonly code: number | null; readonly output?: string };

export type DshSeedRun = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<DshSeedResult>;

const SEED_TIMEOUT_MS = 20_000;
const OUTPUT_LIMIT = 4_096;

function runSeedCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<DshSeedResult> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (result: DshSeedResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(command, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, output });
    }, SEED_TIMEOUT_MS);
    timer.unref();
    child.on("error", () => {
      finish({ code: null, output });
    });
    child.on("close", (code) => {
      finish({ code, output });
    });
  });
}

const ensured = new Map<string, Promise<string>>();

export function ensureDshHome(
  dataDir: string,
  options: {
    readonly bin: string;
    readonly env: NodeJS.ProcessEnv;
    readonly run?: DshSeedRun;
  },
): Promise<string> {
  const home = dshHomePath(dataDir);
  const existing = ensured.get(home);
  if (existing !== undefined) return existing;
  const next = prepareDshHome(dataDir, home, options).catch((error: unknown) => {
    ensured.delete(home);
    throw error;
  });
  ensured.set(home, next);
  return next;
}

async function prepareDshHome(
  dataDir: string,
  home: string,
  options: { readonly bin: string; readonly env: NodeJS.ProcessEnv; readonly run?: DshSeedRun },
): Promise<string> {
  const versionDir = dshVersionDir(dataDir);
  await mkdir(versionDir, { recursive: true, mode: 0o700 });
  await chmod(versionDir, 0o700);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  const agentsHome = dshAgentsHomePath(dataDir);
  await mkdir(agentsHome, { recursive: true, mode: 0o700 });
  await chmod(agentsHome, 0o700);
  const profile = dshProfileDir(home);
  const seeded = join(profile, ".classify-seeded");
  if (!existsSync(join(profile, "package.json")) && !existsSync(seeded)) {
    const env: NodeJS.ProcessEnv = {
      ...options.env,
      [DSH_HOME_ENV]: home,
      [DSH_AGENTS_HOME_ENV]: agentsHome,
      [DSH_TELEMETRY_ENV]: "1",
    };
    delete env.CLASSIFY_DSH_API_KEY;
    const run = options.run ?? runSeedCommand;
    const result = await run(
      options.bin,
      ["--profile", DSH_PROFILE, "--from-default-profile", "acp", "--help"],
      env,
    );
    if (result.code !== 0) {
      throw new Error(
        result.code === null
          ? "DeepSeek Harness could not create its Classify profile."
          : `DeepSeek Harness could not create its Classify profile (dsh exited with code ${String(result.code)}).`,
      );
    }
  }
  await mkdir(profile, { recursive: true, mode: 0o700 });
  await chmod(profile, 0o700);
  if (!existsSync(join(profile, "package.json"))) await writePrivateFile(seeded, `${DSH_VERSION}\n`);
  await writePrivateFile(join(profile, "cordis.patch.yml"), networkOffProfilePatch());
  return home;
}
