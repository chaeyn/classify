import { AGENT_ENGINES } from "@chaeyn/classify-protocol";
import { antigravityAccountArgs } from "../../accounts/antigravity-homes.js";
import { claudeAccountEnv } from "../../accounts/claude-homes.js";
import { engineTokenId } from "../../accounts/engine-token.js";
import { ACP_ENGINES, type AcpEngineEntry } from "../../engines/acp-engines.js";
import { ACP_SIGN_IN_HOST } from "../../engines/acp.js";
import { CLAUDE_ENGINE, claudeSessionFields } from "../../engines/claude.js";
import type { EngineBinary } from "../../engines/resolve.js";
import { ENGINES } from "../../engines/worker.js";
import type { CacheTtl, ChatEngineName } from "../types.js";
import { claudeAdapterCommand } from "./adapter.js";

export type AfterReply = {
  readonly usage: boolean;
  readonly background: boolean;
  readonly quiet: boolean;
};

export type ChatEngine = {
  readonly name: ChatEngineName;
  readonly label: string;
  readonly acp: AcpEngineEntry | null;
  readonly ownId: string | null;
  readonly binary: EngineBinary | null;
  readonly beside: EngineBinary | null;
  readonly command: () => Promise<readonly string[]>;
  readonly accountArgs: (accountId: string) => readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly accountEnv: (accountId: string) => Readonly<Record<string, string>>;
  readonly sessionFields: (cacheTtl: CacheTtl | undefined, persist?: boolean) => Readonly<Record<string, unknown>>;
  readonly signIn: "status" | "session";
  readonly signInHost: string | null;
  readonly classifyTool: (title: string) => boolean;
  readonly allowOwnTools: boolean;
  readonly ownShell: boolean;
  readonly afterReply: AfterReply | null;
  readonly omitsCachedReads: boolean;
  readonly continueOnStepLimit: boolean;
  readonly promptMaxBytes: number | null;
};

const ANTIGRAVITY_PROMPT_MAX_BYTES = 180_000;

const MCP = CLAUDE_ENGINE.mcpServerName;

function acpChatEngine(
  name: Exclude<ChatEngineName, "claude">,
  classifyTool: RegExp,
  allowOwnTools = false,
  promptMaxBytes: number | null = null,
  ownId: string | null = engineTokenId(name),
  accountArgs: (accountId: string) => readonly string[] = () => [],
): ChatEngine {
  const entry = ACP_ENGINES[name];
  const waits = entry.continueAfterSettle === true || entry.replyEndsWithUsage === true || entry.deferWhileBackground === true;
  return {
    name,
    label: entry.label,
    acp: entry,
    ownId,
    binary: ENGINES[name],
    beside: null,
    command: () => Promise.resolve(entry.command),
    accountArgs,
    env: entry.env ?? {},
    accountEnv: () => ({}),
    sessionFields: () => ({}),
    signIn: "session",
    signInHost: ACP_SIGN_IN_HOST,
    classifyTool: (title) => classifyTool.test(title),
    allowOwnTools,
    ownShell: true,
    afterReply: waits
      ? { usage: entry.replyEndsWithUsage === true, background: entry.deferWhileBackground === true, quiet: entry.continueAfterSettle === true }
      : null,
    omitsCachedReads: entry.usageOmitsCachedReads === true,
    continueOnStepLimit: entry.continueOnStepLimit === true,
    promptMaxBytes,
  };
}

export const CHAT_ENGINES: Readonly<Record<ChatEngineName, ChatEngine>> = {
  claude: {
    name: "claude",
    label: "Claude Code",
    acp: null,
    ownId: null,
    binary: null,
    beside: ENGINES.claude,
    command: claudeAdapterCommand,
    accountArgs: () => [],
    env: CLAUDE_ENGINE.env,
    accountEnv: claudeAccountEnv,
    sessionFields: claudeSessionFields,
    signIn: "status",
    signInHost: null,
    classifyTool: (title) => title.startsWith(CLAUDE_ENGINE.toolPrefix),
    allowOwnTools: false,
    ownShell: false,
    afterReply: null,
    omitsCachedReads: false,
    continueOnStepLimit: false,
    promptMaxBytes: null,
  },
  antigravity: acpChatEngine(
    "antigravity",
    new RegExp(`^(?:Run(?:ning)? mcp_${MCP}_\\S+?|MCP Tool \\S+?)\\??$`),
    true,
    ANTIGRAVITY_PROMPT_MAX_BYTES,
    null,
    antigravityAccountArgs,
  ),
  grok: acpChatEngine("grok", new RegExp(`^${MCP}__\\S+$`)),
};

export function chatEngineName(value: string): ChatEngineName | null {
  return AGENT_ENGINES.find((item): item is ChatEngineName => item === value && item !== "codex") ?? null;
}
