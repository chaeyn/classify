import {
  OAuthError,
  REGISTRATION_SENTINEL,
  checkState,
  createNonce,
  createPkce,
  createState,
  issuedClientId,
  listenLoopback,
  verifyIdToken,
  type IdTokenClaims,
} from "./index.js";
import type { LoopbackPage } from "./callback-page.js";

export type FetchLike = typeof fetch;

export const CHATGPT_ISSUER = "https://auth.openai.com";
export const CHATGPT_AUTHORIZE_PATH = "/api/accounts/authorize";
export const CHATGPT_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
export const CHATGPT_RESOURCE = "https://api.openai.com/v1";
export const CHATGPT_SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const CHATGPT_SHARING_SCOPE = "chatgpt.tokens.use.direct";
export const DYNAMIC_AGENT_CLIENT = "dynamic_agent_client";
export const AGENT_NAME_HINT = "Classify";
export const REDIRECT_PATH = "/auth/callback";
export const DEFAULT_EXPIRES_IN_SECONDS = 3600;
export const CHATGPT_AUTH_CLAIM = "https://api.openai.com/auth";
export const CHATGPT_UNSHAREABLE_PLANS: readonly string[] = ["free"];

export type ChatGptCredential = {
  readonly clientId: string;
  readonly subject: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly scopes: readonly string[];
  readonly idToken: string;
  readonly idTokenIat: number;
};

export type ChatGptRefresh = {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly scopes: readonly string[];
};

export type ChatGptSignInStep =
  | "discovery"
  | "callback"
  | "client"
  | "token_request"
  | "token_response"
  | "id_token"
  | "scope";

export type ChatGptSignInDetail = {
  readonly cause?: unknown;
  readonly step?: ChatGptSignInStep;
  readonly status?: number;
  readonly oauthError?: string;
  readonly oauthErrorDescription?: string;
  readonly fields?: readonly string[];
  readonly scopes?: readonly string[];
  readonly plan?: string;
};

export class ChatGptSignInError extends Error {
  override name = "ChatGptSignInError";

  readonly code: "scope" | "plan" | "state" | "client" | "access_denied" | "token" | "discovery";
  readonly step: ChatGptSignInStep;
  readonly status?: number;
  readonly oauthError?: string;
  readonly oauthErrorDescription?: string;
  readonly fields?: readonly string[];
  readonly scopes?: readonly string[];
  readonly plan?: string;

  constructor(code: ChatGptSignInError["code"], message: string, detail: ChatGptSignInDetail = {}) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.code = code;
    this.step = detail.step ?? defaultStep(code);
    if (detail.status !== undefined) this.status = detail.status;
    if (detail.oauthError !== undefined) this.oauthError = detail.oauthError;
    if (detail.oauthErrorDescription !== undefined) this.oauthErrorDescription = detail.oauthErrorDescription;
    if (detail.fields !== undefined) this.fields = detail.fields;
    if (detail.scopes !== undefined) this.scopes = detail.scopes;
    if (detail.plan !== undefined) this.plan = detail.plan;
  }
}

function defaultStep(code: ChatGptSignInError["code"]): ChatGptSignInStep {
  if (code === "scope" || code === "plan") return "scope";
  if (code === "client") return "client";
  if (code === "discovery") return "discovery";
  if (code === "token") return "token_response";
  return "callback";
}

const LOG_TEXT_MAX = 300;

export function describeChatGptSignInFailure(error: unknown): string {
  if (typeof error !== "object" || error === null) return `message=${quoted(String(error))}`;
  const record = error as Record<string, unknown>;
  const parts: string[] = [];
  const name = typeof record.name === "string" ? record.name : "Error";
  parts.push(`name=${safeToken(name)}`);
  if (typeof record.code === "string") parts.push(`code=${safeToken(record.code)}`);
  if (typeof record.step === "string") parts.push(`step=${safeToken(record.step)}`);
  if (typeof record.status === "number") parts.push(`status=${String(record.status)}`);
  if (typeof record.oauthError === "string") parts.push(`error=${safeToken(record.oauthError)}`);
  if (typeof record.oauthErrorDescription === "string") {
    parts.push(`description=${quoted(record.oauthErrorDescription)}`);
  }
  if (Array.isArray(record.fields)) parts.push(`fields=${safeList(record.fields)}`);
  if (Array.isArray(record.scopes)) parts.push(`scopes=${safeList(record.scopes)}`);
  if (typeof record.plan === "string") parts.push(`plan=${safeToken(record.plan)}`);
  parts.push(`message=${quoted(typeof record.message === "string" ? record.message : "")}`);
  if (record.cause instanceof Error && record.cause.message.length > 0) {
    parts.push(`cause=${quoted(record.cause.message)}`);
  }
  return parts.join(" ");
}

function cleanText(value: string): string {
  const cleaned = Array.from(value, (char) => (isControl(char) ? " " : char)).join("").replace(/ +/g, " ").trim();
  return cleaned.length > LOG_TEXT_MAX ? `${cleaned.slice(0, LOG_TEXT_MAX)}…` : cleaned;
}

function isControl(char: string): boolean {
  const point = char.codePointAt(0) ?? 0;
  return point < 0x20 || point === 0x7f;
}

function quoted(value: string): string {
  return JSON.stringify(cleanText(value));
}

function safeToken(value: string): string {
  return cleanText(value).replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
}

function safeList(values: readonly unknown[]): string {
  return values.filter((value): value is string => typeof value === "string").map(safeToken).join(",");
}

export class ChatGptRefreshError extends Error {
  override name = "ChatGptRefreshError";

  readonly code: string;
  readonly final: boolean;

  constructor(code: string, final: boolean, message: string) {
    super(message);
    this.code = code;
    this.final = final;
  }
}

type Discovery = {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
};

export async function signInWithChatGpt(deps: {
  readonly fetch: FetchLike;
  readonly issuer: string;
  readonly hostId: string;
  readonly clientId?: string;
  readonly open?: (authorizeUrl: string) => boolean | Promise<boolean>;
  readonly readPaste?: () => string | Promise<string>;
  readonly now: Date;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly page?: LoopbackPage;
}): Promise<ChatGptCredential> {
  const discovery = await discover(deps.fetch, deps.issuer, deps.signal);
  const pkce = createPkce();
  const state = createState();
  const nonce = createNonce();
  const registering = deps.clientId === undefined;
  const pendingClientId = registering ? REGISTRATION_SENTINEL : deps.clientId;
  const callback = await listenLoopback({
    path: REDIRECT_PATH,
    ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.readPaste === undefined ? {} : { readPaste: deps.readPaste }),
    ...(deps.page === undefined ? {} : { page: deps.page }),
    open: (redirectUri) => {
      const authorizeUrl = authorizationUrl(discovery.authorizationEndpoint, {
        redirectUri,
        clientId: registering ? DYNAMIC_AGENT_CLIENT : pendingClientId,
        hostId: deps.hostId,
        registering,
        state,
        nonce,
        challenge: pkce.challenge,
      });
      if (deps.open === undefined) return false;
      return deps.open(authorizeUrl);
    },
  });
  try {
    checkState(state, callback.params.state);
  } catch (error) {
    if (error instanceof OAuthError && error.code === "state") {
      throw new ChatGptSignInError("state", error.message, { cause: error, step: "callback" });
    }
    throw error;
  }
  const callbackError = callback.params.error;
  if (callbackError !== undefined) {
    const description = callback.params.error_description;
    throw new ChatGptSignInError(
      callbackError === "access_denied" ? "access_denied" : "token",
      "the sign-in was not authorized",
      {
        step: "callback",
        oauthError: callbackError,
        ...(description === undefined || description.length === 0 ? {} : { oauthErrorDescription: description }),
      },
    );
  }
  const code = callback.params.code;
  if (code === undefined || code.length === 0) {
    throw new ChatGptSignInError("token", "the callback did not include a code", { step: "callback" });
  }
  let clientId: string;
  try {
    clientId = issuedClientId({
      pendingClientId,
      ...(callback.params.client_id === undefined ? {} : { returnedClientId: callback.params.client_id }),
    });
  } catch (error) {
    if (error instanceof OAuthError) throw new ChatGptSignInError("client", error.message, { cause: error, step: "client" });
    throw error;
  }
  if (clientId === DYNAMIC_AGENT_CLIENT || clientId === REGISTRATION_SENTINEL) {
    throw new ChatGptSignInError("client", "the registration sentinel is not a client id");
  }
  let token: TokenBody;
  try {
    token = await postForm(deps.fetch, discovery.tokenEndpoint, {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: pkce.verifier,
      redirect_uri: callback.redirectUri,
      resource: CHATGPT_RESOURCE,
    }, deps.signal);
  } catch (error) {
    throw planRefusal(error) ?? error;
  }
  const idToken = token.idToken;
  const refreshToken = token.refreshToken;
  if (idToken === undefined || refreshToken === undefined) {
    throw new ChatGptSignInError("token", "the token response was not usable", { step: "token_response" });
  }
  if (!token.scopes.includes(CHATGPT_SHARING_SCOPE)) {
    const plan = chatgptPlanType(idToken);
    if (plan !== undefined && !planShareable(plan)) {
      throw new ChatGptSignInError("plan", "the ChatGPT plan cannot be shared", { step: "scope", scopes: token.scopes, plan });
    }
    throw new ChatGptSignInError("scope", "the plan was not shared", {
      step: "scope",
      scopes: token.scopes,
      ...(plan === undefined ? {} : { plan }),
    });
  }
  const claims = await verifiedClaims(deps.fetch, deps.issuer, idToken, clientId, nonce, deps.now, deps.signal);
  return {
    clientId,
    subject: claims.sub,
    accessToken: token.accessToken,
    refreshToken,
    expiresAt: expiry(deps.now, token.expiresIn),
    scopes: token.scopes,
    idToken,
    idTokenIat: claims.iat,
  };
}

export function chatgptPlanType(idToken: string): string | undefined {
  const payload = idToken.split(".")[1];
  if (payload === undefined || !/^[A-Za-z0-9_-]+$/.test(payload)) return undefined;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(claims)) return undefined;
  const auth = claims[CHATGPT_AUTH_CLAIM];
  const plan = isRecord(auth) ? auth.chatgpt_plan_type : claims.chatgpt_plan_type;
  return typeof plan === "string" && plan.length > 0 ? plan.toLowerCase().slice(0, 40) : undefined;
}

function planShareable(plan: string): boolean {
  return !CHATGPT_UNSHAREABLE_PLANS.includes(plan);
}

function planRefusal(error: unknown): ChatGptSignInError | undefined {
  if (!(error instanceof ChatGptSignInError)) return undefined;
  if (error.step !== "token_request" || error.oauthError !== "invalid_grant") return undefined;
  return new ChatGptSignInError("plan", "the ChatGPT plan cannot be shared", {
    cause: error,
    step: "token_request",
    ...(error.status === undefined ? {} : { status: error.status }),
    oauthError: error.oauthError,
    ...(error.oauthErrorDescription === undefined ? {} : { oauthErrorDescription: error.oauthErrorDescription }),
  });
}

export async function refreshChatGpt(
  credential: { readonly clientId: string; readonly refreshToken: string },
  deps: { readonly fetch: FetchLike; readonly issuer: string; readonly now: Date; readonly signal?: AbortSignal },
): Promise<ChatGptRefresh> {
  const discovery = await discover(deps.fetch, deps.issuer, deps.signal);
  const token = await postRefresh(deps.fetch, discovery.tokenEndpoint, {
    grant_type: "refresh_token",
    client_id: credential.clientId,
    refresh_token: credential.refreshToken,
    resource: CHATGPT_RESOURCE,
  }, deps.signal);
  return {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken ?? credential.refreshToken,
    expiresAt: expiry(deps.now, token.expiresIn),
    scopes: token.scopes,
  };
}

export async function loadIssuerKeys(
  fetchImpl: FetchLike,
  issuer: string,
  signal?: AbortSignal,
): Promise<readonly Record<string, unknown>[]> {
  const discovery = await discover(fetchImpl, issuer, signal);
  const body = await getJson(fetchImpl, discovery.jwksUri, signal);
  if (!isRecord(body) || !Array.isArray(body.keys)) throw new ChatGptSignInError("discovery", "the issuer did not publish keys");
  const keys: Record<string, unknown>[] = [];
  for (const key of body.keys) {
    if (isRecord(key)) keys.push(key);
  }
  return keys;
}

function authorizationUrl(
  endpoint: string,
  input: {
    readonly redirectUri: string;
    readonly clientId: string;
    readonly hostId: string;
    readonly registering: boolean;
    readonly state: string;
    readonly nonce: string;
    readonly challenge: string;
  },
): string {
  const url = new URL(endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  if (input.registering) url.searchParams.set("agent_name_hint", AGENT_NAME_HINT);
  url.searchParams.set("ext_agent_host_id", input.hostId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", CHATGPT_SCOPES);
  url.searchParams.set("resource", CHATGPT_RESOURCE);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", input.challenge);
  return url.toString();
}

async function verifiedClaims(
  fetchImpl: FetchLike,
  issuer: string,
  idToken: string,
  audience: string,
  nonce: string,
  now: Date,
  signal: AbortSignal | undefined,
): Promise<IdTokenClaims> {
  const keys = await loadIssuerKeys(fetchImpl, issuer, signal);
  try {
    return verifyIdToken(idToken, { keys, issuer, audience, nonce, now });
  } catch (error) {
    if (error instanceof OAuthError) throw new ChatGptSignInError("token", error.message, { cause: error, step: "id_token" });
    throw error;
  }
}

type TokenBody = {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  readonly expiresIn: number;
  readonly scopes: readonly string[];
};

async function postForm(
  fetchImpl: FetchLike,
  url: string,
  fields: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<TokenBody> {
  let response: Response;
  try {
    response = await request(fetchImpl, url, fields, signal);
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new ChatGptSignInError("token", "the token request failed", { cause: error, step: "token_request" });
  }
  const text = await response.text().catch(() => "");
  const body = parseJson(text);
  if (!response.ok) {
    const oauthError = oauthErrorCode(body);
    const description = oauthErrorDescription(body);
    throw new ChatGptSignInError("token", "the token request was rejected", {
      step: "token_request",
      status: response.status,
      ...(oauthError === undefined ? {} : { oauthError }),
      ...(description === undefined ? {} : { oauthErrorDescription: description }),
    });
  }
  if (body === undefined) {
    throw new ChatGptSignInError("token", "the token response was not JSON", { step: "token_response", status: response.status });
  }
  return readToken(body, true);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function postRefresh(
  fetchImpl: FetchLike,
  url: string,
  fields: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<TokenBody> {
  let response: Response;
  try {
    response = await request(fetchImpl, url, fields, signal);
  } catch (error) {
    if (error instanceof ChatGptRefreshError) throw error;
    throw new ChatGptRefreshError("network", false, "the token request failed");
  }
  let body: unknown;
  try {
    body = await readBody(response);
  } catch {
    throw new ChatGptRefreshError("network", false, "the token response was not JSON");
  }
  if (!response.ok) {
    const code = oauthErrorCode(body);
    if (code === "invalid_client") throw new ChatGptRefreshError(code, false, "the ChatGPT client configuration is unusable");
    if (code !== undefined && finalRefreshCode(code)) {
      throw new ChatGptRefreshError(code, true, "the refresh token is no longer valid");
    }
    throw new ChatGptRefreshError(code ?? "network", false, "the token request failed");
  }
  try {
    return readToken(body, false);
  } catch {
    throw new ChatGptRefreshError("network", false, "the token response was not usable");
  }
}

function finalRefreshCode(code: string): boolean {
  return code === "invalid_grant" || code === "invalid_refresh_token" || code === "token_expired" || code.startsWith("refresh_token_");
}

function oauthErrorCode(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  if (typeof body.error === "string" && body.error.length > 0) return body.error;
  if (isRecord(body.error) && typeof body.error.code === "string") return body.error.code;
  return undefined;
}

function oauthErrorDescription(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  if (typeof body.error_description === "string" && body.error_description.length > 0) return body.error_description;
  if (isRecord(body.error) && typeof body.error.message === "string" && body.error.message.length > 0) {
    return body.error.message;
  }
  return undefined;
}

async function request(
  fetchImpl: FetchLike,
  url: string,
  fields: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
): Promise<Response> {
  return fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      "user-agent": AGENT_NAME_HINT,
    },
    body: new URLSearchParams(fields).toString(),
    ...(signal === undefined ? {} : { signal }),
  });
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  return JSON.parse(text) as unknown;
}

function readToken(body: unknown, signingIn: boolean): TokenBody {
  if (!isRecord(body)) {
    throw new ChatGptSignInError("token", "the token response was not an object", { step: "token_response" });
  }
  const fields = Object.keys(body).sort().slice(0, 20);
  const missing = (field: string): ChatGptSignInError =>
    new ChatGptSignInError("token", `the token response did not include ${field}`, { step: "token_response", fields });
  const accessToken = nonEmpty(body.access_token);
  if (accessToken === undefined) throw missing("access_token");
  const refreshToken = nonEmpty(body.refresh_token);
  if (signingIn && refreshToken === undefined) throw missing("refresh_token");
  const idToken = nonEmpty(body.id_token);
  if (signingIn && idToken === undefined) throw missing("id_token");
  return {
    accessToken,
    expiresIn: expiresInOf(body.expires_in),
    scopes: scopesOf(body.scope),
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(idToken === undefined ? {} : { idToken }),
  };
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function expiresInOf(value: unknown): number {
  const seconds = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) return seconds;
  return DEFAULT_EXPIRES_IN_SECONDS;
}

function scopesOf(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(/\s+/).filter((scope) => scope.length > 0);
}

function expiry(now: Date, expiresIn: number): string {
  return new Date(now.getTime() + expiresIn * 1000).toISOString();
}

async function discover(fetchImpl: FetchLike, issuer: string, signal: AbortSignal | undefined): Promise<Discovery> {
  let issuerUrl: URL;
  try {
    issuerUrl = new URL(issuer);
  } catch {
    throw new ChatGptSignInError("discovery", "the issuer URL is not valid");
  }
  if (issuerUrl.protocol !== "https:" && issuerUrl.protocol !== "http:") {
    throw new ChatGptSignInError("discovery", "the issuer URL is not valid");
  }
  const wellKnown = new URL("/.well-known/openid-configuration", issuerUrl);
  const body = await getJson(fetchImpl, wellKnown.toString(), signal);
  if (!isRecord(body)) throw new ChatGptSignInError("discovery", "the issuer configuration was not usable");
  if (typeof body.issuer === "string" && body.issuer !== issuer.replace(/\/$/, "") && body.issuer !== issuer) {
    throw new ChatGptSignInError("discovery", "the issuer configuration was not usable");
  }
  return {
    authorizationEndpoint: httpUrl(body.authorization_endpoint, "the issuer configuration was not usable"),
    tokenEndpoint: httpUrl(body.token_endpoint, "the issuer configuration was not usable"),
    jwksUri: httpUrl(body.jwks_uri, "the issuer configuration was not usable"),
  };
}

function httpUrl(value: unknown, message: string): string {
  if (typeof value !== "string") throw new ChatGptSignInError("discovery", message);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ChatGptSignInError("discovery", message);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ChatGptSignInError("discovery", message);
  return url.toString();
}

async function getJson(fetchImpl: FetchLike, url: string, signal: AbortSignal | undefined): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (error instanceof ChatGptRefreshError) throw error;
    throw new ChatGptSignInError("discovery", "the issuer could not be reached", { cause: error });
  }
  if (!response.ok) throw new ChatGptSignInError("discovery", "the issuer could not be reached");
  try {
    return JSON.parse(await response.text()) as unknown;
  } catch (error) {
    throw new ChatGptSignInError("discovery", "the issuer configuration was not usable", { cause: error });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
