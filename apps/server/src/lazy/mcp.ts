import { createRequire } from "node:module";

export type McpClientModule = typeof import("@modelcontextprotocol/client");
export type McpClientStdioModule = typeof import("@modelcontextprotocol/client/stdio");
export type McpServerModule = typeof import("@modelcontextprotocol/server");
export type McpServerStdioModule = typeof import("@modelcontextprotocol/server/stdio");

let loadedClient: McpClientModule | undefined;
let client: Promise<McpClientModule> | undefined;
let clientStdio: Promise<McpClientStdioModule> | undefined;
let server: Promise<McpServerModule> | undefined;
let serverStdio: Promise<McpServerStdioModule> | undefined;

export function mcpClient(): Promise<McpClientModule> {
  client ??= import("@modelcontextprotocol/client").then((module) => {
    loadedClient = module;
    return module;
  });
  return client;
}

export function mcpClientSync(): McpClientModule {
  if (loadedClient === undefined) loadedClient = createRequire(import.meta.url)("@modelcontextprotocol/client") as McpClientModule;
  return loadedClient;
}

export function mcpClientStdio(): Promise<McpClientStdioModule> {
  clientStdio ??= import("@modelcontextprotocol/client/stdio");
  return clientStdio;
}

export function mcpServer(): Promise<McpServerModule> {
  server ??= import("@modelcontextprotocol/server");
  return server;
}

export function mcpServerStdio(): Promise<McpServerStdioModule> {
  serverStdio ??= import("@modelcontextprotocol/server/stdio");
  return serverStdio;
}
