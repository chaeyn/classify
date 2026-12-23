import { mcpClient, type McpClientModule } from "../lazy/mcp.js";
import {
  gatewayResource,
  parseGatewayUrl,
  placeholderProduct,
  OAUTH_SCOPES_MAX,
  OAUTH_SCOPE_CHARS_MAX,
  type ConnectionState,
  type Connector,
  type OAuthCredential,
} from "@chaeyn/classify-protocol";
import { refreshConnector, type ConnectorCredential } from "@chaeyn/classify-sign-in";
import type { FetchLike } from "../providers/types.js";
import { MethodError } from "../protocol/errors.js";

const REFRESH_WINDOW_MS = 60_000;
const MAX_SEAL_CHARS = 60_000;

const refreshTail = new Map<string, Promise<void>>();

interface OAuthSeal {
  readonly v: 1;
  readonly kind: "oauth";
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly resource: string;
}

export type OAuthAccess =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly authorization: string;
      readonly secrets: readonly string[];
    }
  | { readonly ok: false; readonly reason: "needs_auth" | "missing" | "network" };

export async function assertOAuthCredential(
  connector: Connector,
  credential: OAuthCredential,
  fetchImpl: FetchLike,
): Promise<void> {
  if (connector.target.transport !== "http") {
    throw new MethodError("invalid_params", "an oauth connector needs a remote url");
  }
  const expected = oauthResource(connector, credential.issuer);
  if (expected === null || !sameUrl(credential.resource, expected)) {
    throw new MethodError("invalid_params", "the resource does not match this connector");
  }
  const mcp = await mcpClient();
  let discovered: Awaited<ReturnType<McpClientModule["discoverOAuthServerInfo"]>>;
  try {
    discovered = await mcp.discoverOAuthServerInfo(expected, { fetchFn: fetchImpl });
  } catch {
    throw new MethodError("invalid_params", "the authorization server could not be discovered");
  }
  const metadata = discovered.authorizationServerMetadata;
  const resource = discovered.resourceMetadata;
  if (metadata === undefined || resource === undefined) {
    throw new MethodError("invalid_params", "the authorization server could not be discovered");
  }
  if (!sameUrl(resource.resource, expected)) {
    throw new MethodError("invalid_params", "the resource does not match this connector");
  }
  const servers = resource.authorization_servers ?? [];
  const listed = servers.length === 0 || servers.some((server) => sameUrl(server, credential.issuer));
  if (!listed || !sameUrl(metadata.issuer, credential.issuer)) {
    throw new MethodError("invalid_params", "the authorization server does not match this connector");
  }
  if (!sameUrl(metadata.token_endpoint, credential.tokenEndpoint)) {
    throw new MethodError("invalid_params", "the token endpoint does not match this connector");
  }
  try {
    mcp.assertSecureTokenEndpoint(credential.tokenEndpoint);
  } catch (error) {
    if (error instanceof mcp.InsecureTokenEndpointError) {
      throw new MethodError("invalid_params", "the token endpoint is not https");
    }
    throw error;
  }
}

export function oauthResource(connector: Connector, issuer: string | null): string | null {
  if (connector.target.transport !== "http") return null;
  const product = placeholderProduct(connector.target.url);
  if (product === null) return connector.target.url;
  const gateway = issuer === null ? null : parseGatewayUrl(issuer);
  return gateway === null ? null : gatewayResource(gateway, product);
}

export function encodeOAuthSeal(credential: OAuthCredential): string {
  return sealBlob(oauthSeal(credential));
}

function oauthSeal(credential: OAuthCredential): OAuthSeal {
  return {
    v: 1,
    kind: "oauth",
    issuer: credential.issuer,
    tokenEndpoint: credential.tokenEndpoint,
    clientId: credential.clientId,
    ...(credential.clientSecret === undefined ? {} : { clientSecret: credential.clientSecret }),
    accessToken: credential.accessToken,
    refreshToken: credential.refreshToken,
    expiresAt: credential.expiresAt,
    resource: credential.resource,
  };
}

function sealBlob(seal: OAuthSeal): string {
  const blob = JSON.stringify(seal);
  if (blob.length > MAX_SEAL_CHARS) throw new MethodError("invalid_params", "the sealed credential is too long");
  return blob;
}

export function parseOAuthSeal(blob: string): OAuthSeal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1 || parsed.kind !== "oauth") return null;
  const issuer = parsed.issuer;
  const tokenEndpoint = parsed.tokenEndpoint;
  const clientId = parsed.clientId;
  const accessToken = parsed.accessToken;
  const refreshToken = parsed.refreshToken;
  const expiresAt = parsed.expiresAt;
  const resource = parsed.resource;
  const clientSecret = parsed.clientSecret;
  if (
    typeof issuer !== "string" ||
    typeof tokenEndpoint !== "string" ||
    typeof clientId !== "string" ||
    typeof accessToken !== "string" ||
    typeof refreshToken !== "string" ||
    typeof expiresAt !== "string" ||
    typeof resource !== "string"
  ) {
    return null;
  }
  if (clientSecret !== undefined && typeof clientSecret !== "string") return null;
  return {
    v: 1,
    kind: "oauth",
    issuer,
    tokenEndpoint,
    clientId,
    ...(typeof clientSecret === "string" ? { clientSecret } : {}),
    accessToken,
    refreshToken,
    expiresAt,
    resource,
  };
}

export function sealSecretValues(seal: OAuthSeal): readonly string[] {
  const values = [seal.accessToken, seal.refreshToken];
  if (seal.clientSecret !== undefined) values.push(seal.clientSecret);
  return values;
}

export function unionScopes(current: readonly string[], required: string | undefined): string[] {
  const seen = new Set<string>();
  for (const scope of [current.join(" "), required ?? ""]) {
    for (const token of scope.split(/\s+/u)) if (token.length > 0) seen.add(token);
  }
  if (seen.size === 0) return [...current];
  return [...seen].filter((item) => item.length > 0 && item.length <= OAUTH_SCOPE_CHARS_MAX).slice(0, OAUTH_SCOPES_MAX);
}

export function scopesNote(scopes: readonly string[]): string | null {
  if (scopes.length < OAUTH_SCOPES_MAX) return null;
  return `Kept the first ${String(OAUTH_SCOPES_MAX)} scopes the server granted; any beyond them are not remembered for the next sign-in.`;
}

export async function useOAuthCredential(input: {
  readonly id: string;
  readonly fetch: FetchLike;
  readonly now: Date;
  readonly scopes: readonly string[];
  readonly force?: boolean;
  readonly usedAccessToken?: string;
  readonly readState: () => ConnectionState | null;
  readonly readBlob: () => Promise<string | null>;
  readonly writeBlob: (blob: string) => Promise<void>;
  readonly markNeedsAuth: () => void;
}): Promise<OAuthAccess> {
  return afterRefresh(input.id, () => loadAccess(input));
}

async function loadAccess(input: {
  readonly fetch: FetchLike;
  readonly now: Date;
  readonly scopes: readonly string[];
  readonly force?: boolean;
  readonly usedAccessToken?: string;
  readonly readState: () => ConnectionState | null;
  readonly readBlob: () => Promise<string | null>;
  readonly writeBlob: (blob: string) => Promise<void>;
  readonly markNeedsAuth: () => void;
}): Promise<OAuthAccess> {
  if (input.readState() === "needs_auth") return { ok: false, reason: "needs_auth" };
  const blob = await input.readBlob();
  const seal = blob === null ? null : parseOAuthSeal(blob);
  if (seal === null) return { ok: false, reason: "missing" };
  const expiresAt = Date.parse(seal.expiresAt);
  const near = !Number.isFinite(expiresAt) || expiresAt - input.now.getTime() <= REFRESH_WINDOW_MS;
  const rotated = input.usedAccessToken !== undefined && seal.accessToken !== input.usedAccessToken;
  if ((input.force !== true || rotated) && !near) return granted(seal);
  const refreshed = await refreshConnector(credentialOf(seal, input.scopes), { fetch: input.fetch, now: input.now });
  if (!refreshed.ok) {
    if (refreshed.final) {
      input.markNeedsAuth();
      return { ok: false, reason: "needs_auth" };
    }
    if (Number.isFinite(expiresAt) && expiresAt > input.now.getTime()) return granted(seal);
    return { ok: false, reason: "network" };
  }
  const stored = oauthSeal({
    issuer: refreshed.credential.issuer,
    tokenEndpoint: refreshed.credential.tokenEndpoint,
    clientId: refreshed.credential.clientId,
    ...(refreshed.credential.clientSecret === undefined ? {} : { clientSecret: refreshed.credential.clientSecret }),
    accessToken: refreshed.credential.accessToken,
    refreshToken: refreshed.credential.refreshToken,
    expiresAt: refreshed.credential.expiresAt,
    scopes: [...input.scopes],
    resource: refreshed.credential.resource,
  });
  await input.writeBlob(sealBlob(stored));
  return granted(stored);
}

function granted(seal: OAuthSeal): OAuthAccess {
  return {
    ok: true,
    accessToken: seal.accessToken,
    authorization: `Bearer ${seal.accessToken}`,
    secrets: sealSecretValues(seal),
  };
}

function credentialOf(seal: OAuthSeal, scopes: readonly string[]): ConnectorCredential {
  return {
    issuer: seal.issuer,
    tokenEndpoint: seal.tokenEndpoint,
    clientId: seal.clientId,
    ...(seal.clientSecret === undefined ? {} : { clientSecret: seal.clientSecret }),
    accessToken: seal.accessToken,
    refreshToken: seal.refreshToken,
    expiresAt: seal.expiresAt,
    scopes,
    resource: seal.resource,
  };
}

function afterRefresh<T>(id: string, work: () => Promise<T>): Promise<T> {
  const previous = refreshTail.get(id) ?? Promise.resolve();
  const run = previous.then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  refreshTail.set(id, settled);
  void settled.then(() => {
    if (refreshTail.get(id) === settled) refreshTail.delete(id);
  });
  return run;
}

function sameUrl(left: string, right: string): boolean {
  return trimSlash(left) === trimSlash(right);
}

function trimSlash(value: string): string {
  return value.length > 1 && value.endsWith("/") ? value.slice(0, -1) : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
