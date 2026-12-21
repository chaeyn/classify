import type {
  AuthorizationServerMetadata,
  OAuthClientInformationContext,
  OAuthClientMetadata,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { GOOGLE_AUTHORIZE_PARAMS, googleDefaultClient, googleScope, googleWorkspaceProduct, withGoogleClient } from "./google.js";
import { OAuthError, checkState, createState, listenLoopback } from "./index.js";
import type { LoopbackPage } from "./callback-page.js";

export const DEFAULT_CLIENT_METADATA_URL = "https://maru.chaeyn.com/oauth/client-metadata.json";

const CLIENT_METADATA_URL_ENV = "MARU_OAUTH_CLIENT_METADATA_URL";
const CALLBACK_PATH = "/oauth/callback";
const DEFAULT_EXPIRES_IN = 3600;
const REFUSED_CLIENT_CODES: ReadonlySet<string> = new Set(["invalid_client", "invalid_request", "unauthorized_client"]);

export class SignInError extends Error {
  override name = "SignInError";

  readonly code: "challenge";

  constructor(code: SignInError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type ConnectorCredential = {
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly scopes: readonly string[];
  readonly resource: string;
  readonly account?: string;
};

const ACCOUNT_EMAIL =
  /^[a-z0-9](?:[a-z0-9._+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function reportedAccount(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 320) return null;
  return ACCOUNT_EMAIL.test(email) ? email : null;
}

export type SignInClient = "typed" | "document" | "registered";

export type SignInResult =
  | { readonly ok: true; readonly credential: ConnectorCredential; readonly client: SignInClient }
  | { readonly ok: false; readonly reason: "needs_client" }
  | { readonly ok: false; readonly reason: "registration_refused"; readonly status: number };

export type RefreshResult =
  | { readonly ok: true; readonly credential: ConnectorCredential }
  | { readonly ok: false; readonly final: true; readonly code: "invalid_grant" | "invalid_client" }
  | { readonly ok: false; readonly final: false; readonly code: "network" };

export function clientMetadataUrl(env: NodeJS.ProcessEnv): string {
  const override = env[CLIENT_METADATA_URL_ENV];
  if (typeof override === "string" && override.length > 0) return override;
  return DEFAULT_CLIENT_METADATA_URL;
}

export function parseClientMetadata(value: unknown): { readonly clientId: string; readonly redirectUris: readonly string[] } {
  if (!isRecord(value)) throw new OAuthError("client", "the client metadata is not valid");
  if ("client_secret" in value && value.client_secret !== undefined) {
    throw new OAuthError("client", "the client metadata must not include a client secret");
  }
  const clientId = value.client_id;
  if (typeof clientId !== "string" || clientId.length === 0) {
    throw new OAuthError("client", "the client metadata is missing a client id");
  }
  const redirects = value.redirect_uris;
  if (!Array.isArray(redirects) || redirects.length === 0) {
    throw new OAuthError("redirect", "the client metadata redirects are not loopback");
  }
  const redirectUris: string[] = [];
  for (const item of redirects) {
    if (typeof item !== "string" || !loopbackRedirect(item)) {
      throw new OAuthError("redirect", "the client metadata redirects are not loopback");
    }
    redirectUris.push(item);
  }
  return { clientId, redirectUris };
}

type SignInInput = {
  readonly serverUrl: string;
  readonly fetch: typeof fetch;
  readonly now: Date;
  readonly clientMetadataUrl?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scope?: string;
  readonly open?: (authorizeUrl: string) => boolean | Promise<boolean>;
  readonly readPaste?: () => string | Promise<string>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly log?: (message: string) => void;
  readonly page?: LoopbackPage;
};

type Sdk = Awaited<ReturnType<typeof loadSdk>>;

type Attempt = {
  readonly sdk: Sdk;
  readonly input: SignInInput;
  readonly fetchFn: typeof fetch;
  readonly discovered: OAuthDiscoveryState;
  readonly metadata: AuthorizationServerMetadata;
  readonly account: { current: string | null };
  readonly authorizeParams: Readonly<Record<string, string>>;
};

const refusedErrors = new WeakSet<Error>();

export async function signInConnector(request: SignInInput): Promise<SignInResult> {
  const google = googleWorkspaceProduct(request.serverUrl);
  const input: SignInInput =
    google === null
      ? request
      : withGoogleClient({ ...request, scope: googleScope(google, request.scope) }, googleDefaultClient());
  const authorizeParams = google === null ? {} : GOOGLE_AUTHORIZE_PARAMS;
  const sdk = await loadSdk();
  const account = { current: null as string | null };
  const fetchFn = watchAccount(bindSignal(input.fetch, input.signal), account);
  try {
    const discovered = await sdk.discoverOAuthServerInfo(input.serverUrl, { fetchFn });
    const metadata = requireS256(discovered.authorizationServerMetadata);
    const registers = typeof metadata.registration_endpoint === "string";
    let metadataUrl = selectMetadataUrl(input, metadata);
    if (metadataUrl !== undefined && registers && !(await documentServed(metadataUrl, fetchFn))) {
      input.log?.("the client metadata document could not be read; registering a client instead");
      metadataUrl = undefined;
    }
    if (input.clientId === undefined && metadataUrl === undefined && !registers) {
      return { ok: false, reason: "needs_client" };
    }
    const attempt: Attempt = { sdk, input, fetchFn, discovered, metadata, account, authorizeParams };
    if (metadataUrl === undefined || !registers) return await signInOnce(attempt, metadataUrl);
    try {
      return await signInOnce(attempt, metadataUrl);
    } catch (error) {
      if (!refusedClient(sdk, error)) throw error;
      input.log?.("the authorization server refused the client metadata document; registering a client instead");
      return await signInOnce(attempt, undefined);
    }
  } catch (error) {
    if (error instanceof sdk.RegistrationRejectedError && error.status === 403) {
      return { ok: false, reason: "registration_refused", status: 403 };
    }
    throw error;
  }
}

async function signInOnce(attempt: Attempt, metadataUrl: string | undefined): Promise<SignInResult> {
  const { sdk, input, fetchFn, metadata } = attempt;
  const provider = new MemoryProvider(
    {
      ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
      ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
    },
    metadataUrl,
  );
  provider.saveDiscoveryState(attempt.discovered);
  const callback = await listenLoopback({
    path: CALLBACK_PATH,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.readPaste === undefined ? {} : { readPaste: input.readPaste }),
    ...(input.page === undefined ? {} : { page: input.page }),
    open: async (redirectUri) => {
      provider.redirectUri = redirectUri;
      const result = await sdk.auth(provider, {
        serverUrl: input.serverUrl,
        fetchFn,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
      });
      if (result !== "REDIRECT" || provider.authorizeUrl === undefined) {
        throw new OAuthError("redirect", "the authorization server did not redirect");
      }
      for (const [key, value] of Object.entries(attempt.authorizeParams)) {
        provider.authorizeUrl.searchParams.set(key, value);
      }
      if (input.open === undefined) return false;
      return input.open(provider.authorizeUrl.href);
    },
  });
  checkState(provider.state(), callback.params.state);
  checkCallbackError(callback.params.error, callback.params.error_description);
  const iss = callback.params.iss;
  if (iss !== undefined && iss !== metadata.issuer) {
    throw new OAuthError("token", "the callback issuer does not match");
  }
  const code = callback.params.code;
  if (code === undefined || code.length === 0) {
    throw new OAuthError("redirect", "the callback did not include a code");
  }
  const authorized = await sdk.auth(provider, {
    serverUrl: input.serverUrl,
    fetchFn,
    authorizationCode: code,
    ...(iss === undefined ? {} : { iss }),
    ...(input.scope === undefined ? {} : { scope: input.scope }),
  });
  if (authorized !== "AUTHORIZED") throw new OAuthError("token", "the authorization server did not issue tokens");
  sdk.assertSecureTokenEndpoint(metadata.token_endpoint);
  const client = clientKind(input, metadataUrl);
  input.log?.(`signed in with ${clientLabel(client)}`);
  return { ok: true, credential: credentialFrom(provider, metadata, input, attempt.account.current), client };
}

function checkCallbackError(error: string | undefined, description: string | undefined): void {
  if (error === undefined || error.length === 0) return;
  if (REFUSED_CLIENT_CODES.has(error)) {
    const refused = new OAuthError("client", `the authorization server refused the client (${error})`);
    refusedErrors.add(refused);
    throw refused;
  }
  const shown = readableDescription(description);
  throw new OAuthError("redirect", shown ?? `the authorization server answered ${error.slice(0, 64)}`);
}

function readableDescription(description: string | undefined): string | null {
  if (description === undefined) return null;
  const text = description.trim();
  if (text.length === 0 || text.length > 200 || !/^[\x20-\x7E]+$/.test(text)) return null;
  return text;
}

function refusedClient(sdk: Sdk, error: unknown): boolean {
  if (error instanceof Error && refusedErrors.has(error)) return true;
  return error instanceof sdk.OAuthError && REFUSED_CLIENT_CODES.has(error.code);
}

async function documentServed(url: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) return false;
    return parseClientMetadata(await response.json()).clientId === url;
  } catch {
    return false;
  }
}

function clientKind(input: { readonly clientId?: string }, metadataUrl: string | undefined): SignInClient {
  if (input.clientId !== undefined) return "typed";
  return metadataUrl === undefined ? "registered" : "document";
}

function clientLabel(client: SignInClient): string {
  if (client === "typed") return "the typed client id";
  return client === "document" ? "the client metadata document" : "a registered client";
}

export async function refreshConnector(
  credential: ConnectorCredential,
  deps: { readonly fetch: typeof fetch; readonly now: Date; readonly signal?: AbortSignal },
): Promise<RefreshResult> {
  const {
    OAuthError: SdkOAuthError,
    OAuthErrorCode,
    assertSecureTokenEndpoint,
    refreshAuthorization,
  } = await loadSdk();
  const seenAccount = { current: null as string | null };
  try {
    assertSecureTokenEndpoint(credential.tokenEndpoint);
    const tokens = await refreshAuthorization(credential.issuer, {
      metadata: refreshMetadata(credential),
      clientInformation: {
        client_id: credential.clientId,
        ...(credential.clientSecret === undefined ? {} : { client_secret: credential.clientSecret }),
      },
      refreshToken: credential.refreshToken,
      resource: credential.resource,
      fetchFn: watchAccount(bindSignal(deps.fetch, deps.signal), seenAccount),
    });
    const refreshToken = tokens.refresh_token ?? credential.refreshToken;
    const account = reportedAccount(seenAccount.current ?? credential.account);
    const next: ConnectorCredential = {
      issuer: credential.issuer,
      tokenEndpoint: credential.tokenEndpoint,
      clientId: credential.clientId,
      ...(credential.clientSecret === undefined ? {} : { clientSecret: credential.clientSecret }),
      accessToken: tokens.access_token,
      refreshToken,
      expiresAt: expiresAt(deps.now, tokens.expires_in),
      scopes: tokens.scope === undefined ? credential.scopes : scopeList(tokens.scope),
      resource: credential.resource,
      ...(account === null ? {} : { account }),
    };
    return { ok: true, credential: next };
  } catch (error) {
    if (error instanceof SdkOAuthError) {
      const invalidGrant: string = OAuthErrorCode.InvalidGrant;
      const invalidClient: string = OAuthErrorCode.InvalidClient;
      if (error.code === invalidGrant) return { ok: false, final: true, code: "invalid_grant" };
      if (error.code === invalidClient) return { ok: false, final: true, code: "invalid_client" };
    }
    return { ok: false, final: false, code: "network" };
  }
}

function loadSdk() {
  return import("@modelcontextprotocol/client");
}

class MemoryProvider {
  readonly clientMetadataUrl?: string;
  redirectUri = "";
  authorizeUrl: URL | undefined;
  private verifier = "";
  private stateValue = "";
  private discovery: OAuthDiscoveryState | undefined;
  private client: StoredOAuthClientInformation | undefined;
  private saved: StoredOAuthTokens | undefined;
  private resource: string | undefined;

  constructor(
    private readonly preset: { readonly clientId?: string; readonly clientSecret?: string },
    metadataUrl: string | undefined,
  ) {
    if (metadataUrl !== undefined) this.clientMetadataUrl = metadataUrl;
  }

  get redirectUrl(): string {
    return this.redirectUri;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Classify",
      redirect_uris: [this.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    if (this.stateValue.length === 0) this.stateValue = createState();
    return this.stateValue;
  }

  clientInformation(ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
    const issuer = ctx?.issuer ?? this.client?.issuer ?? this.saved?.issuer;
    if (this.preset.clientId !== undefined) {
      return {
        client_id: this.preset.clientId,
        ...(this.preset.clientSecret === undefined ? {} : { client_secret: this.preset.clientSecret }),
        ...(issuer === undefined ? {} : { issuer }),
      };
    }
    if (this.client === undefined) return undefined;
    if (this.client.issuer !== undefined || issuer === undefined) return this.client;
    return { ...this.client, issuer };
  }

  saveClientInformation(clientInformation: StoredOAuthClientInformation, ctx?: OAuthClientInformationContext): void {
    const issuer = clientInformation.issuer ?? ctx?.issuer;
    this.client = issuer === undefined || clientInformation.issuer !== undefined ? clientInformation : { ...clientInformation, issuer };
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.saved;
  }

  saveTokens(tokens: StoredOAuthTokens, ctx?: OAuthClientInformationContext): void {
    const issuer = tokens.issuer ?? ctx?.issuer;
    this.saved = issuer === undefined || tokens.issuer !== undefined ? tokens : { ...tokens, issuer };
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    this.authorizeUrl = authorizationUrl;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }

  saveResourceUrl(resourceUrl: string): void {
    this.resource = resourceUrl;
  }

  resourceUrl(): string | undefined {
    return this.resource;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }
}

function selectMetadataUrl(
  input: { readonly clientId?: string; readonly clientMetadataUrl?: string },
  metadata: AuthorizationServerMetadata,
): string | undefined {
  if (input.clientId !== undefined) return undefined;
  if (metadata.client_id_metadata_document_supported !== true) return undefined;
  return input.clientMetadataUrl ?? clientMetadataUrl(process.env);
}

function requireS256(metadata: AuthorizationServerMetadata | undefined): AuthorizationServerMetadata {
  const methods = metadata?.code_challenge_methods_supported;
  if (metadata === undefined || methods === undefined || !methods.includes("S256")) {
    throw new SignInError("challenge", "the authorization server does not support S256");
  }
  return metadata;
}

function credentialFrom(
  provider: MemoryProvider,
  metadata: AuthorizationServerMetadata,
  input: { readonly serverUrl: string; readonly now: Date; readonly scope?: string; readonly clientMetadataUrl?: string },
  account: string | null,
): ConnectorCredential {
  const tokens = provider.tokens();
  if (tokens === undefined || tokens.refresh_token === undefined || tokens.refresh_token.length === 0) {
    throw new OAuthError("token", "the token response did not include a refresh token");
  }
  const client = provider.clientInformation();
  const clientId = client?.client_id ?? provider.clientMetadataUrl;
  if (clientId === undefined || clientId.length === 0) {
    throw new OAuthError("client", "the authorization server did not issue a client id");
  }
  const secret = client?.client_secret;
  const scope = tokens.scope ?? input.scope;
  return {
    issuer: metadata.issuer,
    tokenEndpoint: metadata.token_endpoint,
    clientId,
    ...(secret === undefined || secret.length === 0 ? {} : { clientSecret: secret }),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAt(input.now, tokens.expires_in),
    scopes: scopeList(scope),
    resource: provider.resourceUrl() ?? input.serverUrl,
    ...(account === null ? {} : { account }),
  };
}

function refreshMetadata(credential: ConnectorCredential): AuthorizationServerMetadata {
  return {
    issuer: credential.issuer,
    authorization_endpoint: credential.issuer,
    token_endpoint: credential.tokenEndpoint,
    response_types_supported: ["code"],
  };
}

function expiresAt(now: Date, expiresIn: unknown): string {
  const seconds = typeof expiresIn === "number" && Number.isFinite(expiresIn) ? expiresIn : DEFAULT_EXPIRES_IN;
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

const SCOPES_MAX = 1024;
const SCOPE_CHARS_MAX = 256;

function scopeList(scope: string | undefined): readonly string[] {
  if (scope === undefined || scope.length === 0) return [];
  return scope
    .split(" ")
    .filter((item) => item.length > 0 && item.length <= SCOPE_CHARS_MAX)
    .slice(0, SCOPES_MAX);
}

function watchAccount(fetchFn: typeof fetch, sink: { current: string | null }): typeof fetch {
  return async (input, init) => {
    const response = await fetchFn(input, init);
    const account = await accountFromToken(response);
    if (account !== null) sink.current = account;
    return response;
  };
}

async function accountFromToken(response: Response): Promise<string | null> {
  try {
    const copy = response.clone();
    const type = copy.headers.get("content-type") ?? "";
    if (!type.includes("json")) return null;
    const parsed: unknown = await copy.json();
    if (!isRecord(parsed) || typeof parsed.access_token !== "string" || parsed.access_token.length === 0) return null;
    return reportedAccount(parsed.email) ?? idTokenEmail(parsed.id_token);
  } catch {
    return null;
  }
}

function idTokenEmail(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  const payload = idToken.split(".")[1];
  if (payload === undefined || payload.length === 0) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isRecord(claims) || claims.email_verified === false) return null;
    return reportedAccount(claims.email);
  } catch {
    return null;
  }
}

function bindSignal(fetchFn: typeof fetch, signal: AbortSignal | undefined): typeof fetch {
  if (signal === undefined) return fetchFn;
  return (input, init) => fetchFn(input, { ...init, signal: init?.signal ?? signal });
}

function loopbackRedirect(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return url.hostname === "127.0.0.1" || url.hostname === "localhost";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
