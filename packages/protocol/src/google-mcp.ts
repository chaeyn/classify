export const GOOGLE_MCP_ENABLED: boolean = true;

export const GOOGLE_MCP_ENV = "CLASSIFY_GOOGLE_MCP";

export const GOOGLE_MCP_CONNECTORS: ReadonlySet<string> = new Set([
  "gmail-mcp",
  "calendar-mcp",
  "drive-mcp",
  "docs-mcp",
  "sheets-mcp",
  "slides-mcp",
]);

type Env = Readonly<Record<string, string | undefined>>;

function processEnv(): Env {
  const host = (globalThis as { readonly process?: { readonly env?: Env } }).process;
  return host?.env ?? {};
}

export function googleMcpEnabled(env: Env = processEnv()): boolean {
  const setting = env[GOOGLE_MCP_ENV];
  if (setting === "0") return false;
  if (setting === "1") return true;
  return GOOGLE_MCP_ENABLED;
}

export type GatewayProduct = "gmail" | "calendar" | "drive";

export const GOOGLE_GATEWAY_PLACEHOLDER = "https://gateway.invalid";

export const GOOGLE_GATEWAY_CONNECTORS: ReadonlyMap<string, GatewayProduct> = new Map([
  ["gmail", "gmail"],
  ["calendar", "calendar"],
  ["drive", "drive"],
]);

const GATEWAY_URL = /^(?:(https?):\/\/)?([A-Za-z0-9.-]+|\[::1\])(?::(\d{1,5}))?(?:\/(?:mcp(?:\/(?:(?:gmail|calendar|drive)\/?)?)?)?)?$/;
const PLACEHOLDER_URL = /^https:\/\/gateway\.invalid\/mcp\/(gmail|calendar|drive)\/?$/;
const DEFAULT_PORT: Readonly<Record<string, string>> = { https: "443", http: "80" };

export function parseGatewayUrl(text: string): string | null {
  const match = GATEWAY_URL.exec(text.trim());
  if (match === null) return null;
  const scheme = match[1] ?? "https";
  const host = (match[2] ?? "").toLowerCase();
  const port = match[3];
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (scheme !== "https" && !loopback) return null;
  if (host.startsWith(".") || host.endsWith(".") || host.includes("..")) return null;
  const origin = `${scheme}://${host}${port === undefined || port === DEFAULT_PORT[scheme] ? "" : `:${port}`}`;
  return origin === GOOGLE_GATEWAY_PLACEHOLDER ? null : origin;
}

export function gatewayResource(gateway: string, product: GatewayProduct): string {
  return `${gateway}/mcp/${product}`;
}

export function placeholderProduct(url: string): GatewayProduct | null {
  const match = PLACEHOLDER_URL.exec(url)?.[1];
  return match === "gmail" || match === "calendar" || match === "drive" ? match : null;
}
