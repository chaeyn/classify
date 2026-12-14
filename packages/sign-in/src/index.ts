import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  webcrypto,
  type KeyObject,
} from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  CALLBACK_CSP,
  callbackPage,
  type CallbackResult,
  type CallbackState,
  type LoopbackPage,
} from "./callback-page.js";
import { pageLanguage, type PageLanguage } from "./web-page.js";

export const REGISTRATION_SENTINEL = "registration-sentinel";

const SKEW_MS = 60_000;
export const PAGE_WAIT_MS = 60_000;

export class OAuthError extends Error {
  override name = "OAuthError";

  readonly code: "state" | "redirect" | "client" | "timeout" | "token";

  constructor(code: OAuthError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type Pkce = {
  readonly verifier: string;
  readonly challenge: string;
};

export type LoopbackCallback = {
  readonly redirectUri: string;
  readonly params: Readonly<Record<string, string>>;
};

export type IdTokenClaims = {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string;
  readonly exp: number;
  readonly iat: number;
  readonly nonce?: string;
};

export function createPkce(): Pkce {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function createState(): string {
  return base64url(randomBytes(32));
}

export function createNonce(): string {
  return base64url(randomBytes(32));
}

export async function listenLoopback(options: {
  readonly path: string;
  readonly port?: number;
  readonly signal?: AbortSignal;
  readonly open?: (redirectUri: string) => boolean | Promise<boolean>;
  readonly readPaste?: () => string | Promise<string>;
  readonly timeoutMs?: number;
  readonly page?: LoopbackPage;
  readonly pageWaitMs?: number;
}): Promise<LoopbackCallback> {
  if (!options.path.startsWith("/")) throw new OAuthError("redirect", "the callback path must start with /");
  const timeoutMs = options.timeoutMs ?? 300_000;
  const server = createServer();
  const port = await listen(server, options.port ?? 0);
  const redirectUri = `http://127.0.0.1:${String(port)}${options.path}`;
  let settled = false;
  let resolveCallback: (value: LoopbackCallback) => void = () => undefined;
  let rejectCallback: (error: unknown) => void = () => undefined;
  const callback = new Promise<LoopbackCallback>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  const finish = (params: Readonly<Record<string, string>>): void => {
    if (settled) return;
    settled = true;
    resolveCallback({ redirectUri, params });
  };
  const fail = (error: unknown): void => {
    if (settled) return;
    settled = true;
    rejectCallback(error);
  };
  const held = new Set<Promise<void>>();
  const page = options.page ?? {};
  const pageWaitMs = options.pageWaitMs ?? PAGE_WAIT_MS;
  server.on("request", (request, response) => {
    const answered = acceptCallback(request, response, options.path, finish, page, pageWaitMs);
    if (answered === undefined) return;
    held.add(answered);
    void answered.finally(() => held.delete(answered));
  });
  const timer = setTimeout(() => {
    fail(new OAuthError("timeout", "the sign-in callback timed out"));
  }, timeoutMs);
  const onAbort = (): void => {
    fail(new OAuthError("timeout", "the sign-in callback was cancelled"));
  };
  if (options.signal?.aborted === true) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const opening = Promise.resolve(options.open === undefined ? false : options.open(redirectUri));
    opening.catch(() => undefined);
    const opened = await Promise.race([opening, callback.then(() => true, () => true)]);
    if (opened) return await callback;
    if (options.readPaste === undefined) {
      throw new OAuthError("redirect", "there is no browser and no pasted URL");
    }
    const readPaste = options.readPaste;
    const pasted = Promise.resolve(readPaste())
      .then((raw) => pastedCallback(raw, redirectUri))
      .catch((error: unknown) => {
        if (settled) return new Promise<LoopbackCallback>(() => undefined);
        throw error;
      });
    return await Promise.race([callback, pasted]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    if (held.size === 0) await closeServer(server);
    else {
      server.close();
      void Promise.allSettled([...held]).then(() => closeServer(server));
    }
  }
}

export function parseRedirectUrl(raw: string, expected: string): URL {
  let url: URL;
  let target: URL;
  try {
    url = new URL(raw);
    target = new URL(expected);
  } catch {
    throw new OAuthError("redirect", "the redirect URL is not valid");
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new OAuthError("redirect", "the redirect URL must use http://127.0.0.1");
  }
  if (url.username !== "" || url.password !== "") {
    throw new OAuthError("redirect", "the redirect URL must use http://127.0.0.1");
  }
  if (url.port !== target.port || url.pathname !== target.pathname) {
    throw new OAuthError("redirect", "the redirect URL does not match the callback");
  }
  return url;
}

export function checkState(expected: string, actual: string | undefined): void {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual ?? "");
  if (left.length === 0 || left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new OAuthError("state", "the state does not match");
  }
}

export function issuedClientId(input: {
  readonly pendingClientId: string;
  readonly returnedClientId?: string;
}): string {
  const pending = input.pendingClientId;
  const returned = input.returnedClientId;
  if (pending === REGISTRATION_SENTINEL) {
    if (returned === undefined || returned.length === 0 || returned === REGISTRATION_SENTINEL) {
      throw new OAuthError("client", "the callback did not include an issued client id");
    }
    return returned;
  }
  if (returned === undefined || returned.length === 0) return pending;
  if (returned !== pending) throw new OAuthError("client", "the callback client id does not match");
  return pending;
}

export function verifyIdToken(
  token: string,
  options: {
    readonly keys: readonly object[];
    readonly issuer: string;
    readonly audience: string;
    readonly nonce?: string;
    readonly now: Date;
  },
): IdTokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OAuthError("token", "the ID token is not valid");
  const encodedHeader = parts[0];
  const encodedPayload = parts[1];
  const encodedSignature = parts[2];
  if (encodedHeader === undefined || encodedPayload === undefined || encodedSignature === undefined) {
    throw new OAuthError("token", "the ID token is not valid");
  }
  const header = decodeJson(encodedHeader);
  const alg = header.alg;
  if (alg === "none" || (alg !== "RS256" && alg !== "ES256")) {
    throw new OAuthError("token", "the ID token algorithm is not supported");
  }
  const kid = header.kid;
  if (kid !== undefined && (typeof kid !== "string" || kid.length === 0)) {
    throw new OAuthError("token", "the ID token key is not published");
  }
  const signature = decodeBytes(encodedSignature);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  if (kid === undefined) {
    const candidates = options.keys
      .filter(isRecord)
      .filter((published) => published.alg === undefined || published.alg === alg)
      .map(publicJwk)
      .filter((jwk): jwk is webcrypto.JsonWebKey => jwk !== undefined && jwk.kty === (alg === "RS256" ? "RSA" : "EC"));
    if (candidates.length === 0) throw new OAuthError("token", "the ID token key is not published");
    const matched = candidates.some((jwk) =>
      signatureValid(alg, createPublicKey({ key: jwk, format: "jwk" }), signingInput, signature),
    );
    if (!matched) throw new OAuthError("token", "the ID token signature is not valid");
  } else {
    const published = options.keys.find((key) => isRecord(key) && key.kid === kid);
    if (published === undefined || !isRecord(published)) throw new OAuthError("token", "the ID token key is not published");
    const jwk = publicJwk(published);
    if (jwk === undefined) throw new OAuthError("token", "the ID token key is not published");
    if (typeof published.alg === "string" && published.alg !== alg) throw new OAuthError("token", "the ID token algorithm is not supported");
    const key = createPublicKey({ key: jwk, format: "jwk" });
    if (!signatureValid(alg, key, signingInput, signature)) {
      throw new OAuthError("token", "the ID token signature is not valid");
    }
  }
  const payload = decodeJson(encodedPayload);
  if (payload.iss !== options.issuer) throw new OAuthError("token", "the ID token issuer is not valid");
  if (!audienceMatches(payload.aud, options.audience)) throw new OAuthError("token", "the ID token audience is not valid");
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) throw new OAuthError("token", "the ID token is not valid");
  if (options.now.getTime() > payload.exp * 1000 + SKEW_MS) throw new OAuthError("token", "the ID token is expired");
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) throw new OAuthError("token", "the ID token is not valid");
  if (typeof payload.sub !== "string" || payload.sub.length < 1 || payload.sub.length > 256) {
    throw new OAuthError("token", "the ID token is not valid");
  }
  const nonce = typeof payload.nonce === "string" ? payload.nonce : undefined;
  if (options.nonce !== undefined && nonce !== options.nonce) throw new OAuthError("token", "the ID token nonce is not valid");
  return {
    sub: payload.sub,
    iss: options.issuer,
    aud: options.audience,
    exp: payload.exp,
    iat: payload.iat,
    ...(nonce === undefined ? {} : { nonce }),
  };
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function decodeBytes(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new OAuthError("token", "the ID token is not valid");
  return Buffer.from(value, "base64url");
}

function decodeJson(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(decodeBytes(value).toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new OAuthError("token", "the ID token is not valid");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof OAuthError) throw error;
    throw new OAuthError("token", "the ID token is not valid");
  }
}

function isRecord(value: object): value is Record<string, unknown> {
  return !Array.isArray(value);
}

function publicJwk(value: Record<string, unknown>): webcrypto.JsonWebKey | undefined {
  const alg = typeof value.alg === "string" ? { alg: value.alg } : {};
  if (value.kty === "RSA" && typeof value.n === "string" && typeof value.e === "string") {
    return { kty: "RSA", n: value.n, e: value.e, ...alg };
  }
  if (value.kty === "EC" && value.crv === "P-256" && typeof value.x === "string" && typeof value.y === "string") {
    return { kty: "EC", crv: "P-256", x: value.x, y: value.y, ...alg };
  }
  return undefined;
}

function signatureValid(alg: "RS256" | "ES256", key: KeyObject, signingInput: string, signature: Buffer): boolean {
  if (alg === "RS256") return verify("RSA-SHA256", Buffer.from(signingInput), key, signature);
  return verify("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" }, signature);
}

function audienceMatches(aud: unknown, audience: string): boolean {
  if (typeof aud === "string") return aud === audience;
  return Array.isArray(aud) && aud.some((item) => item === audience);
}

function acceptCallback(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  finish: (params: Readonly<Record<string, string>>) => void,
  page: LoopbackPage,
  pageWaitMs: number,
): Promise<void> | undefined {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method !== "GET" || url.pathname !== path) {
    response.writeHead(request.method === "GET" ? 404 : 405, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return undefined;
  }
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    if (!Object.hasOwn(params, key)) params[key] = value;
  });
  const language = page.language ?? pageLanguage(headerText(request.headers["accept-language"]));
  finish(params);
  if (page.result === undefined) {
    const refused = params.error !== undefined && params.error.length > 0;
    writePage(response, pageFor(refused ? { ok: false } : undefined, language, page.returnUrl));
    return undefined;
  }
  return settledResult(page.result, pageWaitMs).then((result) => {
    writePage(response, pageFor(result, language, page.returnUrl));
  });
}

function settledResult(result: Promise<CallbackResult>, waitMs: number): Promise<CallbackResult | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, waitMs);
    timer.unref();
    result.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

function pageFor(result: CallbackResult | undefined, language: PageLanguage, returnUrl: string | undefined): string {
  const state: CallbackState = result === undefined ? "received" : result.ok ? "ok" : "failed";
  return callbackPage({
    state,
    language,
    ...(result?.title === undefined ? {} : { title: result.title }),
    ...(result?.message === undefined ? {} : { message: result.message }),
    ...(result?.detail === undefined ? {} : { detail: result.detail }),
    ...(returnUrl === undefined ? {} : { returnUrl }),
  });
}

function writePage(response: ServerResponse, html: string): void {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": CALLBACK_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    connection: "close",
  });
  response.end(html);
}

function headerText(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(",") : value;
}

function pastedCallback(raw: string, redirectUri: string): LoopbackCallback {
  const url = parseRedirectUrl(raw.trim(), redirectUri);
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    if (!Object.hasOwn(params, key)) params[key] = value;
  });
  return { redirectUri, params };
}

function listen(server: ReturnType<typeof createServer>, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new OAuthError("redirect", "the callback listener has no port"));
        return;
      }
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}

export {
  DEFAULT_CLIENT_METADATA_URL,
  SignInError,
  clientMetadataUrl,
  parseClientMetadata,
  refreshConnector,
  reportedAccount,
  signInConnector,
} from "./mcp.js";

export type { ConnectorCredential, RefreshResult, SignInClient, SignInResult } from "./mcp.js";

export * from "./callback-page.js";
export * from "./web-page.js";
export * from "./chatgpt.js";
export * from "./github.js";
export * from "./google.js";
export * from "./host-id.js";
