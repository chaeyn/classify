import { isProduct, type Product } from "../../../catalog/google/server/tools.mjs";
import { INVITE_ONLY, isAllowed, revokeGrant } from "./allow.js";
import { openValue, randomId, signValue } from "./crypto.js";
import {
  AUTHORIZE_LIMIT,
  CODE_TTL_SECONDS,
  REGISTER_LIMIT,
  TXN_TTL_SECONDS,
  type GatewayEnv,
} from "./env.js";
import {
  exchangeGoogleCode,
  ensureFresh,
  googleAuthorizeUrl,
  GoogleAuthError,
  type GoogleProps,
} from "./google.js";
import {
  deleteTxn,
  exchangeAuthorizationCode,
  issueCode,
  loadClient,
  loadRefresh,
  loadTxn,
  refreshTokens,
  revokeRefresh,
  saveClient,
  saveTxn,
  storeGrantProps,
  type ClientRecord,
  type TxnRecord,
} from "./grants.js";
import { clientIp, json, oauthError, readCookie, readLimited, redirect, setCookie } from "./http.js";
import { loopbackCallback } from "./loopback.js";
import { pageLanguage } from "../../../packages/sign-in/src/web-page.js";
import { consentPage } from "./pages.js";
import { allowRate } from "./rate.js";

const APPROVED = "approved";
const TXN = "txn";
const UPSTREAM = "upstream";

export function authorizationMetadata(env: GatewayEnv): Response {
  return json({
    issuer: env.issuer,
    authorization_endpoint: `${env.issuer}/authorize`,
    token_endpoint: `${env.issuer}/token`,
    registration_endpoint: `${env.issuer}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["gmail", "calendar", "drive"],
    authorization_response_iss_parameter_supported: true,
  });
}

export function protectedResourceMetadata(env: GatewayEnv, pathname: string): Response | null {
  const product = productFromPath(pathname.replace("/.well-known/oauth-protected-resource", ""));
  if (product === null) return null;
  return json({
    resource: resourceFor(env, product),
    authorization_servers: [env.issuer],
    scopes_supported: [product],
    bearer_methods_supported: ["header"],
    resource_name: `Classify ${product}`,
  });
}

export function resourceFor(env: GatewayEnv, product: Product): string {
  return `${env.issuer}/mcp/${product}`;
}

export function productFromPath(pathname: string): Product | null {
  const match = /^\/mcp\/(gmail|calendar|drive)$/.exec(pathname);
  const product = match?.[1];
  if (product === undefined || !isProduct(product)) return null;
  return product;
}

function productFromResource(issuer: string, resource: string): Product | null {
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return null;
  }
  if (url.origin !== new URL(issuer).origin) return null;
  if (url.search !== "" || url.hash !== "") return null;
  return productFromPath(url.pathname);
}

export async function registerClient(request: Request, env: GatewayEnv): Promise<Response> {
  if (!(await allowRate(env.kv, "register", clientIp(request), REGISTER_LIMIT, env.now()))) {
    return oauthError("temporarily_unavailable", "too many registration requests", 429);
  }
  const text = await readLimited(request, 8192);
  if (text === null) return oauthError("invalid_client_metadata", "the registration body is too large", 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "the registration body is not JSON", 400);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return oauthError("invalid_client_metadata", "the registration body is not an object", 400);
  }
  const body = parsed as Record<string, unknown>;
  const redirects = body.redirect_uris;
  if (!Array.isArray(redirects) || redirects.length < 1 || redirects.length > 4) {
    return oauthError("invalid_redirect_uri", "redirect URIs must be loopback /oauth/callback", 400);
  }
  const redirectUris: string[] = [];
  for (const item of redirects) {
    if (typeof item !== "string" || !loopbackCallback(item)) {
      return oauthError("invalid_redirect_uri", "redirect URIs must be loopback /oauth/callback", 400);
    }
    redirectUris.push(item);
  }
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== "none") {
    return oauthError("invalid_client_metadata", "the client must use no client secret", 400);
  }
  const clientId = randomId(24);
  const record: ClientRecord = { clientId, name: clientName(body.client_name), redirectUris };
  await saveClient(env, record);
  return json(
    {
      client_id: clientId,
      client_name: record.name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

export async function authorizeGet(request: Request, env: GatewayEnv): Promise<Response> {
  if (!(await allowRate(env.kv, "authorize", clientIp(request), AUTHORIZE_LIMIT, env.now()))) {
    return oauthError("temporarily_unavailable", "too many authorization requests", 429);
  }
  const url = new URL(request.url);
  const client = await loadClient(env, url.searchParams.get("client_id") ?? "");
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = limited(url.searchParams.get("state"));
  const refused = (error: string): Response => failAuthorize(env, client, redirectUri, state, error);
  if (client === null || !client.redirectUris.includes(redirectUri) || !loopbackCallback(redirectUri)) {
    return refused("invalid_request");
  }
  if (url.searchParams.get("response_type") !== "code") return refused("unsupported_response_type");
  if (url.searchParams.get("code_challenge_method") !== "S256") return refused("invalid_request");
  const challenge = url.searchParams.get("code_challenge") ?? "";
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(challenge)) return refused("invalid_request");
  const product = productFromResource(env.issuer, url.searchParams.get("resource") ?? "");
  if (product === null) return refused("invalid_target");
  if (!scopeOk(url.searchParams.get("scope"), product)) return refused("invalid_scope");
  if (state === null) return refused("invalid_request");
  const txnId = randomId(24);
  const txn: TxnRecord = {
    clientId: client.clientId,
    redirectUri,
    challenge,
    resource: resourceFor(env, product),
    product,
    scope: product,
    classifyState: state,
  };
  await saveTxn(env, txnId, txn, TXN_TTL_SECONDS);
  const secure = new URL(request.url).protocol === "https:";
  const txnCookie = setCookie("classify_txn", await signValue(env.cookieKey, TXN, txnId), TXN_TTL_SECONDS, secure);
  const approved = await readApproved(request, env);
  if (approved.includes(client.clientId)) return sendToGoogle(env, request, txnId, product, [txnCookie]);
  return new Response(consentPage({ clientName: client.name, product, txn: txnId, language: pageLanguage(request.headers.get("accept-language")) }), {
    status: 200,
    headers: htmlHeaders(txnCookie),
  });
}

export async function authorizePost(request: Request, env: GatewayEnv): Promise<Response> {
  if (!(await allowRate(env.kv, "authorize", clientIp(request), AUTHORIZE_LIMIT, env.now()))) {
    return oauthError("temporarily_unavailable", "too many authorization requests", 429);
  }
  const text = await readLimited(request, 8192);
  if (text === null) return oauthError("invalid_request", "the consent body is too large", 400);
  const form = new URLSearchParams(text);
  const txnId = form.get("txn") ?? "";
  const decision = form.get("decision");
  const cookie = await openCookie(request, env, "classify_txn", TXN);
  if (cookie === null || !cookieEquals(cookie, txnId)) return oauthError("invalid_request", "the consent session is missing", 400);
  const txn = await loadTxn(env, txnId);
  if (txn === null) return oauthError("invalid_request", "the consent session has expired", 400);
  const secure = new URL(request.url).protocol === "https:";
  if (decision === "deny") {
    await deleteTxn(env, txnId);
    return redirect(errorRedirect(env, txn, "access_denied"), [
      setCookie("classify_txn", "", 0, secure),
      setCookie("classify_upstream", "", 0, secure),
    ]);
  }
  if (decision !== "approve") return oauthError("invalid_request", "the consent decision is missing", 400);
  const approved = await readApproved(request, env);
  const next = approved.includes(txn.clientId) ? approved : [...approved, txn.clientId].slice(-20);
  const approvedCookie = setCookie(
    "classify_approved",
    await signValue(env.cookieKey, APPROVED, JSON.stringify(next)),
    30 * 24 * 3600,
    secure,
  );
  return sendToGoogle(env, request, txnId, txn.product, [approvedCookie]);
}

export async function handleCallback(request: Request, env: GatewayEnv): Promise<Response> {
  const url = new URL(request.url);
  const txnId = url.searchParams.get("state") ?? "";
  const upstream = await openCookie(request, env, "classify_upstream", UPSTREAM);
  const secure = url.protocol === "https:";
  const clear = [setCookie("classify_txn", "", 0, secure), setCookie("classify_upstream", "", 0, secure)];
  if (upstream === null || !cookieEquals(upstream, txnId)) {
    return oauthError("invalid_request", "the sign-in session is missing", 400);
  }
  const txn = await loadTxn(env, txnId);
  await deleteTxn(env, txnId);
  if (txn === null) return oauthError("invalid_request", "the sign-in session has expired", 400);
  if (url.searchParams.get("error") !== null || (url.searchParams.get("code") ?? "").length === 0) {
    return redirect(errorRedirect(env, txn, "access_denied"), clear);
  }
  let props: GoogleProps;
  try {
    props = await exchangeGoogleCode(env, url.searchParams.get("code") ?? "", txn.product);
  } catch (error) {
    if (error instanceof GoogleAuthError && error.kind === "temporary") {
      return oauthError("temporarily_unavailable", "Google did not complete the sign-in", 503);
    }
    return redirect(errorRedirect(env, txn, "access_denied"), clear);
  }
  if (!(await isAllowed(env.kv, props.email))) {
    console.log("callback refused: account not on the allow list");
    return redirect(errorRedirect(env, txn, "access_denied", INVITE_ONLY), clear);
  }
  const code = await issueCode(env, txn, props, CODE_TTL_SECONDS);
  const done = new URL(txn.redirectUri);
  done.searchParams.set("code", code);
  done.searchParams.set("state", txn.classifyState);
  done.searchParams.set("iss", env.issuer);
  return redirect(done.href, clear);
}

export async function handleToken(request: Request, env: GatewayEnv): Promise<Response> {
  const text = await readLimited(request, 8192);
  if (text === null) return oauthError("invalid_request", "the token body is too large", 400);
  const form = new URLSearchParams(text);
  if ((form.get("client_secret") ?? "").length > 0) return oauthError("invalid_client", "the client has no secret", 401);
  const clientId = form.get("client_id") ?? "";
  const client = await loadClient(env, clientId);
  if (client === null) return oauthError("invalid_client", "the client is not registered", 401);
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    const issued = await exchangeAuthorizationCode(env, {
      code: form.get("code") ?? "",
      verifier: form.get("code_verifier") ?? "",
      clientId,
      redirectUri: form.get("redirect_uri") ?? "",
    });
    if (issued === null) return oauthError("invalid_grant", "the authorization code was refused", 400);
    return tokenResponse(issued);
  }
  if (grantType === "refresh_token") {
    const refreshToken = form.get("refresh_token") ?? "";
    const loaded = await loadRefresh(env, refreshToken, clientId);
    if (loaded === "missing" || loaded === "expired") {
      if (loaded === "expired") await revokeRefresh(env, refreshToken);
      return oauthError("invalid_grant", "sign in again", 400);
    }
    if (!(await isAllowed(env.kv, loaded.props.email))) {
      await revokeGrant(env.kv, loaded.grantId);
      return oauthError("invalid_grant", INVITE_ONLY, 400);
    }
    try {
      const fresh = await ensureFresh(env, loaded.props);
      if (fresh !== loaded.props) await storeGrantProps(env, loaded.grantId, loaded.propsKey, fresh);
    } catch (error) {
      if (error instanceof GoogleAuthError && error.kind === "invalid_grant") {
        await revokeRefresh(env, refreshToken);
        return oauthError("invalid_grant", "sign in again", 400);
      }
      return oauthError("temporarily_unavailable", "the Google token could not be refreshed", 503);
    }
    const issued = await refreshTokens(env, refreshToken, clientId);
    if (issued === "missing" || issued === "expired") return oauthError("invalid_grant", "sign in again", 400);
    return tokenResponse(issued);
  }
  return oauthError("unsupported_grant_type", "the grant type is not supported", 400);
}

function tokenResponse(issued: { accessToken: string; refreshToken: string; expiresIn: number; scope: string; email: string }): Response {
  return json({
    access_token: issued.accessToken,
    token_type: "Bearer",
    expires_in: issued.expiresIn,
    refresh_token: issued.refreshToken,
    scope: issued.scope,
    ...(issued.email.length > 0 ? { email: issued.email } : {}),
  });
}

function sendToGoogle(env: GatewayEnv, request: Request, txnId: string, product: Product, cookies: readonly string[]): Promise<Response> {
  const secure = new URL(request.url).protocol === "https:";
  return signValue(env.cookieKey, UPSTREAM, txnId).then((signed) =>
    redirect(googleAuthorizeUrl(env, product, txnId), [...cookies, setCookie("classify_upstream", signed, TXN_TTL_SECONDS, secure)]),
  );
}

function failAuthorize(
  env: GatewayEnv,
  client: ClientRecord | null,
  redirectUri: string,
  state: string | null,
  error: string,
): Response {
  if (client !== null && state !== null && client.redirectUris.includes(redirectUri) && loopbackCallback(redirectUri)) {
    const url = new URL(redirectUri);
    url.searchParams.set("error", error);
    url.searchParams.set("state", state);
    url.searchParams.set("iss", env.issuer);
    return redirect(url.href);
  }
  return oauthError(error, "the authorization request was refused", 400);
}

function errorRedirect(env: GatewayEnv, txn: TxnRecord, error: string, description?: string): string {
  const url = new URL(txn.redirectUri);
  url.searchParams.set("error", error);
  if (description !== undefined) url.searchParams.set("error_description", description);
  url.searchParams.set("state", txn.classifyState);
  url.searchParams.set("iss", env.issuer);
  return url.href;
}

function scopeOk(scope: string | null, product: Product): boolean {
  if (scope === null || scope.trim().length === 0) return true;
  return scope.split(" ").filter((item) => item.length > 0).every((item) => item === product);
}

function limited(value: string | null): string | null {
  if (value === null || value.length < 1 || value.length > 512) return null;
  return value;
}

function clientName(value: unknown): string {
  if (typeof value !== "string") return "Classify";
  const cleaned = value.replace(/[^\x20-\x7E]/g, "").trim().slice(0, 80);
  return cleaned.length > 0 ? cleaned : "Classify";
}

function cookieEquals(left: string, right: string): boolean {
  return left.length === right.length && left === right;
}

async function openCookie(request: Request, env: GatewayEnv, name: string, purpose: string): Promise<string | null> {
  const raw = readCookie(request.headers.get("cookie"), name);
  if (raw === null) return null;
  return openValue(env.cookieKey, purpose, raw);
}

async function readApproved(request: Request, env: GatewayEnv): Promise<readonly string[]> {
  const payload = await openCookie(request, env, "classify_approved", APPROVED);
  if (payload === null) return [];
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(-20);
  } catch {
    return [];
  }
}

function htmlHeaders(cookie: string): Headers {
  return new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": cookie,
  });
}
