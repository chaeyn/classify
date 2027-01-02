import { engineName } from "@chaeyn/classify-protocol";
import type { AcpEngineConfig } from "./acp.js";

interface AcpSignIn {
  readonly deviceArgs: readonly string[] | null;
  readonly pasteCodeArgs?: readonly string[];
  readonly pasteCodeFormat?: "json";
  readonly tokenEnv: string | null;
  readonly tokenSource?: string;
  readonly tokenFormat?: "json";
  readonly onDevice?: string;
  readonly sessionProbe?: true;
}

export interface AcpEngineEntry extends AcpEngineConfig {
  readonly signIn: AcpSignIn;
}

export const ACP_ENGINE_NAMES = ["copilot", "auggie", "kiro", "grok", "antigravity", "qwen", "opencode", "pi", "dsh"] as const;

export type AcpEngineName = (typeof ACP_ENGINE_NAMES)[number];

export const ACP_ENGINES: Readonly<Record<AcpEngineName, AcpEngineEntry>> = {
  copilot: {
    name: "copilot",
    label: "GitHub Copilot",
    command: ["copilot", "--acp"],
    installDirs: ["~/.local/share/gh/copilot"],
    versionArgs: ["--version"],
    signIn: { deviceArgs: ["login", "--device-code"], tokenEnv: "COPILOT_GITHUB_TOKEN" },
  },
  auggie: {
    name: "auggie",
    label: "Auggie",
    command: ["auggie", "--acp"],
    versionArgs: ["--version"],
    signIn: {
      deviceArgs: null,
      pasteCodeArgs: ["auth", "login", "--headless", "--json"],
      pasteCodeFormat: "json",
      tokenEnv: "AUGMENT_SESSION_AUTH",
      tokenSource: "the session JSON from a signed-in machine",
      tokenFormat: "json",
    },
  },
  kiro: {
    name: "kiro",
    label: "Kiro",
    command: ["kiro-cli", "acp"],
    installDirs: ["/Applications/Kiro CLI.app/Contents/MacOS"],
    versionArgs: ["--version"],
    signIn: { deviceArgs: ["login", "--license", "free", "--use-device-flow"], tokenEnv: "KIRO_API_KEY" },
  },
  grok: {
    name: "grok",
    label: "Grok Build",
    command: ["grok", "agent", "stdio"],
    installDirs: ["~/.grok/bin"],
    versionArgs: ["--version"],
    signIn: { deviceArgs: ["login", "--device-auth"], tokenEnv: "XAI_API_KEY" },
  },
  antigravity: {
    name: "antigravity",
    label: "Antigravity",
    command: ["agy", "acp"],
    versionArgs: ["--version"],
    authMethod: "oauth-personal",
    authMethods: ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"],
    sessionModel: true,
    detachedRequests: true,
    continueAfterSettle: true,
    deferWhileBackground: true,
    replyEndsWithUsage: true,
    usageOmitsCachedReads: true,
    runningToolTitles: true,
    continueOnStepLimit: true,
    signIn: { deviceArgs: null, pasteCodeArgs: ["acp", "--login"], tokenEnv: null },
  },
  qwen: {
    name: "qwen",
    label: "Qwen Code",
    command: ["qwen", "--acp"],
    versionArgs: ["--version"],
    sessionModel: true,
    signIn: { deviceArgs: null, tokenEnv: null, onDevice: "qwen, then /auth", sessionProbe: true },
  },
  opencode: {
    name: "opencode",
    label: "OpenCode",
    command: ["opencode", "acp"],
    installDirs: ["~/.opencode/bin"],
    versionArgs: ["--version"],
    sessionModel: true,
    modelOption: true,
    signIn: { deviceArgs: null, tokenEnv: null, onDevice: "opencode auth login" },
  },
  pi: {
    name: "pi",
    label: "Pi",
    command: ["pi-acp"],
    versionBin: "pi",
    versionArgs: ["--version"],
    sessionModel: true,
    modelOption: true,
    signIn: { deviceArgs: null, tokenEnv: null, onDevice: "pi, then /login" },
  },
  dsh: {
    name: "dsh",
    label: "DeepSeek Harness",
    command: ["dsh", "--profile", "classify-acp"],
    versionArgs: ["--version"],
    modelOption: true,
    signIn: { deviceArgs: null, tokenEnv: null },
  },
};

export function acpEngineName(engine: string | null | undefined): AcpEngineName | null {
  if (engine === null || engine === undefined) return null;
  const current = engineName(engine);
  return ACP_ENGINE_NAMES.find((name) => name === current) ?? null;
}

export function acpEngineEntry(engine: string | null | undefined): AcpEngineEntry | null {
  const name = acpEngineName(engine);
  return name === null ? null : ACP_ENGINES[name];
}

export function engineAuthSettingKey(engine: string, deviceId?: string): string {
  if (deviceId === undefined || deviceId.length === 0) return `engine.${engine}.auth`;
  return `engine.${engine}.auth.${deviceId}`;
}

export function acpAuthMethod(
  entry: Pick<AcpEngineConfig, "authMethod" | "authMethods">,
  chosen: { readonly account?: string | null; readonly device?: string | null },
): string | undefined {
  const allowed = entry.authMethods;
  const pick = (value: string | null | undefined): string | undefined => {
    if (value === undefined || value === null || value.length === 0) return undefined;
    if (allowed === undefined || !allowed.includes(value)) return undefined;
    return value;
  };
  return pick(chosen.device) ?? pick(chosen.account) ?? entry.authMethod;
}
