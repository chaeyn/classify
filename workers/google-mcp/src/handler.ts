import { CLIENT_METADATA_PATH, serveClientMetadata } from "./client-metadata.js";
import { configured, type GatewayEnv } from "./env.js";
import { corsPreflight, html, json, oauthError, withCors } from "./http.js";
import { handleMcp } from "./mcp.js";
import {
  authorizationMetadata,
  authorizeGet,
  authorizePost,
  handleCallback,
  handleToken,
  productFromPath,
  protectedResourceMetadata,
  registerClient,
} from "./oauth.js";
import { homePage, privacyPage } from "./pages.js";

const NOT_CONFIGURED = "the gateway is not configured";
const RETIRED = "Google connectors moved to Google's own MCP servers. Update Classify and sign in again.";

export async function handle(request: Request, env: GatewayEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS" && allowsCors(path)) return corsPreflight();
  if (retired(path, env)) {
    return finish(path, path === "/token" ? oauthError("invalid_grant", RETIRED, 400) : oauthError("invalid_request", RETIRED, 410));
  }
  if (needsConfiguration(path) && !configured(env)) {
    return finish(path, oauthError("server_error", NOT_CONFIGURED, 503));
  }
  if (request.method === "POST" && foreignOrigin(request, env)) {
    return finish(path, oauthError("invalid_request", "the origin was refused", 403));
  }
  return finish(path, await route(request, env, path));
}

async function route(request: Request, env: GatewayEnv, path: string): Promise<Response> {
  if (path === "/" && request.method === "GET") return html(homePage());
  if (path === "/privacy" && request.method === "GET") return html(privacyPage());
  if (path === CLIENT_METADATA_PATH && request.method === "GET") return serveClientMetadata(env);
  if (path === "/.well-known/oauth-authorization-server" && request.method === "GET") return authorizationMetadata(env);
  if (path.startsWith("/.well-known/oauth-protected-resource") && request.method === "GET") {
    return protectedResourceMetadata(env, path) ?? json({ error: "not_found" }, 404);
  }
  if (path === "/register" && request.method === "POST") return registerClient(request, env);
  if (path === "/authorize" && request.method === "GET") return authorizeGet(request, env);
  if (path === "/authorize" && request.method === "POST") return authorizePost(request, env);
  if (path === "/token" && request.method === "POST") return handleToken(request, env);
  if (path === "/callback" && request.method === "GET") return handleCallback(request, env);
  const product = productFromPath(path);
  if (product !== null) return handleMcp(request, env, product);
  return json({ error: "not_found" }, 404);
}

function finish(path: string, response: Response): Response {
  return allowsCors(path) ? withCors(response) : response;
}

function allowsCors(path: string): boolean {
  return (
    path === "/register" ||
    path === "/token" ||
    path === CLIENT_METADATA_PATH ||
    path.startsWith("/.well-known/") ||
    path.startsWith("/mcp/")
  );
}

function retired(path: string, env: GatewayEnv): boolean {
  if (env.now() < env.retiredAt) return false;
  return needsConfiguration(path) || path === "/.well-known/oauth-authorization-server" || path.startsWith("/.well-known/oauth-protected-resource");
}

function needsConfiguration(path: string): boolean {
  return path === "/register" || path === "/authorize" || path === "/token" || path === "/callback" || path.startsWith("/mcp/");
}

function foreignOrigin(request: Request, env: GatewayEnv): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  try {
    return new URL(origin).origin !== new URL(env.issuer).origin;
  } catch {
    return true;
  }
}
