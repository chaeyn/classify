import { ENGINES, detectEngine, engineRunner } from "./worker.js";

export const CLAUDE_ADAPTER_PACKAGE = "@agentclientprotocol/claude-agent-acp";
export const CLAUDE_ADAPTER_VERSION = "0.108.1";

export const CLAUDE_IDLE_MS = 10 * 60 * 1000;

export const CLAUDE_SESSION_OPTIONS = {
  tools: [] as readonly string[],
  allowedTools: ["mcp__maru"],
  settingSources: [] as readonly string[],
  strictMcpConfig: true,
  persistSession: false,
  promptSuggestions: false,
} as const;

export const CLAUDE_ENGINE = {
  id: "claude",
  adapter: { package: CLAUDE_ADAPTER_PACKAGE, version: CLAUDE_ADAPTER_VERSION },
  protocol: 1,
  env: { CLAUDE_AGENT_ACP_PROTOCOL: "v1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
  signInMethod: "auth/status",
  toolPrefix: "mcp__maru__",
  mcpServerName: "maru",
  idleMs: CLAUDE_IDLE_MS,
} as const;

type ClaudeSignIn = {
  readonly signedIn: boolean;
  readonly kind: string;
};

type ClaudeSessionOptions = Omit<typeof CLAUDE_SESSION_OPTIONS, "persistSession"> & {
  readonly persistSession: boolean;
  readonly env?: Readonly<Record<string, string>>;
};

export function claudeSessionFields(cacheTtl?: string, persist = false): {
  readonly _meta: { readonly claudeCode: { readonly options: ClaudeSessionOptions } };
} {
  const env = cacheTtl === undefined ? {} : { env: { CLAUDE_CODE_PROMPT_CACHE_TTL: cacheTtl } };
  return { _meta: { claudeCode: { options: { ...CLAUDE_SESSION_OPTIONS, persistSession: persist, ...env } } } };
}

export function readClaudeSignIn(result: unknown): ClaudeSignIn {
  const state = readText(result, "state") ?? "missing";
  const account = readList(result, "accounts")[0];
  const kind = readText(account, "_meta", "claudeCode", "kind");
  const plan = readText(account, "_meta", "claudeCode", "plan");
  const parts = [state, kind, plan].filter((part): part is string => part !== undefined && part.length > 0);
  return { signedIn: state === "authenticated", kind: parts.join(" ") };
}

type ClaudeCli = {
  readonly installed: boolean;
  readonly version: string | null;
  readonly checked?: readonly string[];
};

export function detectClaudeCli(env: NodeJS.ProcessEnv = process.env): Promise<ClaudeCli> {
  return detectEngine(ENGINES.claude, engineRunner(env));
}

export function claudeDoctorDetail(detected: ClaudeCli): string {
  const cli = detected.installed && detected.version !== null ? detected.version : missingText(detected);
  return `adapter ${CLAUDE_ADAPTER_PACKAGE}@${CLAUDE_ADAPTER_VERSION}, tools off, ${CLAUDE_ENGINE.signInMethod}, CLI ${cli}`;
}

function missingText(detected: ClaudeCli): string {
  if (detected.checked === undefined) return "not installed";
  return `not installed (checked: ${detected.checked.join(", ")})`;
}

function readText(value: unknown, ...keys: string[]): string | undefined {
  const found = readPath(value, keys);
  return typeof found === "string" ? found : undefined;
}

function readList(value: unknown, ...keys: string[]): unknown[] {
  const found = readPath(value, keys);
  return Array.isArray(found) ? found : [];
}

function readPath(value: unknown, keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
