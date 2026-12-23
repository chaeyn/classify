import { field, list, text, type Params } from "./jsonrpc.ts";

export type EngineId = "claude-code" | "codex";

export type SignIn = { signedIn: boolean; kind: string };

export type Engine = {
  id: EngineId;
  adapter: { package: string; version: string };
  env: Record<string, string>;
  sessionNew: Params;
  modeId: string | undefined;
  isClassifyTool: (title: string) => boolean;
  signInMethod: string;
  readSignIn: (result: unknown) => SignIn;
  fallback: string;
};

export const ENGINES: Record<EngineId, Engine> = {
  "claude-code": {
    id: "claude-code",
    adapter: { package: "@agentclientprotocol/claude-agent-acp", version: "0.108.1" },
    env: { CLAUDE_AGENT_ACP_PROTOCOL: "v1" },
    sessionNew: {
      _meta: {
        claudeCode: {
          options: {
            tools: [],
            allowedTools: ["mcp__maru"],
            settingSources: [],
            persistSession: false,
          },
        },
      },
    },
    modeId: undefined,
    isClassifyTool: (title) => title.startsWith("mcp__maru__"),
    signInMethod: "auth/status",
    readSignIn: (result) => {
      const state = text(field(result, "state")) ?? "missing";
      const account = list(field(result, "accounts"))[0];
      const kind = text(field(account, "_meta", "claudeCode", "kind"));
      const plan = text(field(account, "_meta", "claudeCode", "plan"));
      return { signedIn: state === "authenticated", kind: [state, kind, plan].filter(Boolean).join(" ") };
    },
    fallback:
      "`claude -p --output-format stream-json --tools '' --mcp-config <stub> --strict-mcp-config --setting-sources ''`, one process per turn",
  },
  codex: {
    id: "codex",
    adapter: { package: "@agentclientprotocol/codex-acp", version: "2.7.0" },
    env: { CODEX_CONFIG: JSON.stringify({ web_search: "disabled" }) },
    sessionNew: {},
    modeId: "read-only",
    isClassifyTool: (title) => title.startsWith("mcp.maru."),
    signInMethod: "authentication/status",
    readSignIn: (result) => {
      const type = text(field(result, "type")) ?? "missing";
      return { signedIn: type !== "unauthenticated" && type !== "missing", kind: type };
    },
    fallback:
      "`codex exec --json` (or `codex app-server`) driven directly, with `-c` overrides for the tool set and Maru's tools as an MCP server in `-c mcp_servers.maru`",
  },
};

export const adapterCommand = (engine: Engine): string[] => [
  "npx",
  "--yes",
  `${engine.adapter.package}@${engine.adapter.version}`,
];
