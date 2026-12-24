import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_ENGINE } from "../../engines/claude.js";
import { SEMI_SPACE_FLAG } from "../../node-flags.js";

type McpStdioServer = {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly { readonly name: string; readonly value: string }[];
};

export function mcpStdioScriptPath(moduleUrl: string = import.meta.url): string {
  const here = fileURLToPath(moduleUrl);
  const ext = here.endsWith(".ts") ? ".ts" : ".js";
  return join(dirname(here), `mcp-stdio${ext}`);
}

export function mcpStdioServer(socket: string, moduleUrl: string = import.meta.url): McpStdioServer {
  return {
    name: CLAUDE_ENGINE.mcpServerName,
    command: process.execPath,
    args: [SEMI_SPACE_FLAG, mcpStdioScriptPath(moduleUrl)],
    env: [{ name: "CLASSIFY_MCP_SOCKET", value: socket }],
  };
}
