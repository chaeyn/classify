import { INVITE_ONLY, isAllowed } from "./allow.js";
import { definitions, invoke, redactText, type Product } from "../../../catalog/google/server/tools.mjs";
import { randomId } from "./crypto.js";
import type { GatewayEnv } from "./env.js";
import { ensureFresh, googleApi, GoogleApiError, GoogleAuthError, refreshGoogle } from "./google.js";
import { openAccess, revokeAccess, writeProps, type OpenAccess } from "./grants.js";
import { empty, json, readLimited } from "./http.js";
import { resourceFor } from "./oauth.js";

const BODY_MAX = 65_536;
const PROTOCOLS = ["2024-10-07", "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];

type RpcId = string | number;

export async function handleMcp(request: Request, env: GatewayEnv, product: Product): Promise<Response> {
  if (request.method === "GET" || request.method === "DELETE") return empty(405, { allow: "POST" });
  if (request.method !== "POST") return empty(405, { allow: "POST" });
  const token = bearer(request);
  if (token === null) return unauthorized(env, product, "a bearer token is required");
  const access = await openAccess(env, token);
  if (access === null || access.resource !== resourceFor(env, product) || access.props.product !== product) {
    return unauthorized(env, product, "sign in again");
  }
  if (!(await isAllowed(env.kv, access.props.email))) {
    await revokeAccess(env, access);
    return unauthorized(env, product, INVITE_ONLY);
  }
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return json({ error: "unsupported_media_type" }, 415);
  const text = await readLimited(request, BODY_MAX);
  if (text === null) return rpcError(null, -32600, "the body is too large", 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "the body is not JSON", 400);
  }
  if (Array.isArray(parsed)) return rpcError(null, -32600, "batch requests are not accepted", 400);
  if (!isRecord(parsed) || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") {
    return rpcError(null, -32600, "the body is not a JSON-RPC request", 400);
  }
  const id = rpcId(parsed.id);
  if (id === undefined) return empty(202);
  if (parsed.method === "initialize") return initialize(id, parsed.params, product);
  if (parsed.method === "ping") return rpc(id, {});
  if (parsed.method === "tools/list") return rpc(id, { tools: toolList(product) });
  if (parsed.method === "tools/call") return callTool(env, access, product, id, parsed.params);
  return rpcError(id, -32601, "the method was not found");
}

function initialize(id: RpcId, params: unknown, product: Product): Response {
  const version = isRecord(params) ? negotiate(params.protocolVersion) : null;
  if (version === null) return rpcError(id, -32602, "the protocol version is not supported");
  return rpc(
    id,
    {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: `classify-google-${product}`, version: "1.0.0" },
    },
    randomId(16),
  );
}

async function callTool(
  env: GatewayEnv,
  access: OpenAccess,
  product: Product,
  id: RpcId,
  params: unknown,
): Promise<Response> {
  if (!isRecord(params) || typeof params.name !== "string") return rpcError(id, -32602, "the tool name is missing");
  const name = params.name;
  const args = params.arguments ?? {};
  let props = access.props;
  const refreshed = await refreshOrRespond(env, access, product, id, props, false);
  if (refreshed instanceof Response) return refreshed;
  props = refreshed;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await invoke(product, name, args, (path, init) => googleApi(env, props.accessToken, path, init));
      return rpc(id, { content: [{ type: "text", text: JSON.stringify(result ?? null) }] });
    } catch (error) {
      if (attempt === 0 && error instanceof GoogleApiError && error.status === 401) {
        const again = await refreshOrRespond(env, access, product, id, props, true);
        if (again instanceof Response) return again;
        props = again;
        continue;
      }
      const message = error instanceof Error ? error.message : "the tool failed";
      return rpc(id, {
        content: [{ type: "text", text: redactText(message, [props.accessToken, props.refreshToken]) }],
        isError: true,
      });
    }
  }
  return rpcError(id, -32603, "the tool failed");
}

async function refreshOrRespond(
  env: GatewayEnv,
  access: OpenAccess,
  product: Product,
  id: RpcId,
  props: OpenAccess["props"],
  force: boolean,
): Promise<OpenAccess["props"] | Response> {
  try {
    const fresh = force ? await refreshGoogle(env, props) : await ensureFresh(env, props);
    if (fresh !== props) await writeProps(env, access, fresh);
    return fresh;
  } catch (error) {
    if (error instanceof GoogleAuthError && error.kind === "invalid_grant") {
      await revokeAccess(env, access);
      return unauthorized(env, product, "sign in again");
    }
    const message = error instanceof Error ? error.message : "Google could not be reached";
    return rpc(id, { content: [{ type: "text", text: message }], isError: true });
  }
}

function toolList(product: Product): readonly { readonly name: string; readonly description: string; readonly inputSchema: unknown }[] {
  return definitions(product).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

function unauthorized(env: GatewayEnv, product: Product, description: string): Response {
  const metadata = `${env.issuer}/.well-known/oauth-protected-resource/mcp/${product}`;
  return json({ error: "invalid_token", error_description: description }, 401, {
    "www-authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}", scope="${product}"`,
  });
}

function negotiate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  for (const version of PROTOCOLS) if (version === value) return version;
  return null;
}

function rpcId(value: unknown): RpcId | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return undefined;
}

function rpc(id: RpcId, result: unknown, session?: string): Response {
  if (session === undefined) return json({ jsonrpc: "2.0", id, result });
  return json({ jsonrpc: "2.0", id, result }, 200, { "mcp-session-id": session });
}

function rpcError(id: RpcId | null, code: number, message: string, status = 200): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status);
}

function bearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  const match = /^Bearer\s+(\S+)$/.exec(header);
  const token = match?.[1];
  if (token === undefined || token.length === 0) return null;
  return token;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
