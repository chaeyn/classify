export type McpClientModule = typeof import("@modelcontextprotocol/client");
export type McpServerModule = typeof import("@modelcontextprotocol/server");
type McpServerStdioModule = typeof import("@modelcontextprotocol/server/stdio");

let client: Promise<McpClientModule> | undefined;
let server: Promise<McpServerModule> | undefined;
let serverStdio: Promise<McpServerStdioModule> | undefined;

export function mcpClient(): Promise<McpClientModule> {
  client ??= import("@modelcontextprotocol/client");
  return client;
}

export function mcpServer(): Promise<McpServerModule> {
  server ??= import("@modelcontextprotocol/server");
  return server;
}

export function mcpServerStdio(): Promise<McpServerStdioModule> {
  serverStdio ??= import("@modelcontextprotocol/server/stdio");
  return serverStdio;
}
