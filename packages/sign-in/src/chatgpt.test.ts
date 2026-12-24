import { createSign, generateKeyPairSync, webcrypto, type KeyObject } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ChatGptSignInError,
  chatgptPlanType,
  describeChatGptSignInFailure,
  refreshChatGpt,
  signInWithChatGpt,
  type FetchLike,
} from "./chatgpt.js";
import { readOrCreateHostId } from "./host-id.js";

const ISSUER = "https://auth.openai.com";
const ISSUED = "oaiapp_testclient0001";
const OTHER = "oaiapp_testclient0002";
const SUBJECT = "subject-synthetic-0001";
const ACCESS = "test-access-token-canary-aaaaaaaaaaaaaaaa";
const REFRESH = "test-refresh-token-canary-bbbbbbbbbbbbbbbb";
const NEW_ACCESS = "test-access-token-canary-cccccccccccccc";
const NEW_REFRESH = "test-refresh-token-canary-dddddddddddddddd";
const SHARING = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const HOST = "urn:uuid:11111111-1111-4111-8111-111111111111";
const SIGNIN_HOST_ID_FILENAME = "signin-host-id";

type TestKey = {
  readonly kid: string;
  readonly alg: "RS256" | "ES256";
  readonly privateKey: KeyObject;
  readonly jwk: webcrypto.JsonWebKey & { readonly kid: string };
};

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

function testKey(alg: TestKey["alg"], kid: string): TestKey {
  const pair =
    alg === "RS256"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const exported = pair.publicKey.export({ format: "jwk" });
  return { kid, alg, privateKey: pair.privateKey, jwk: { ...exported, kid, alg } };
}

function signIdToken(key: TestKey, payload: Readonly<Record<string, unknown>>, withKid = true): string {
  const header = base64url(JSON.stringify({ alg: key.alg, ...(withKid ? { kid: key.kid } : {}), typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const signing = `${header}.${body}`;
  const signer = createSign(key.alg === "RS256" ? "RSA-SHA256" : "SHA256");
  signer.update(signing);
  signer.end();
  const signature =
    key.alg === "RS256" ? signer.sign(key.privateKey) : signer.sign({ key: key.privateKey, dsaEncoding: "ieee-p1363" });
  return `${signing}.${signature.toString("base64url")}`;
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "sign-in-test-"));
  directories.push(directory);
  return directory;
}

type Mode =
  | "ok"
  | "token-network"
  | "no-scope"
  | "bad-nonce"
  | "invalid_grant"
  | "code-invalid-grant"
  | "free-plan"
  | "network"
  | "rejected"
  | "rejected-html"
  | "not-json"
  | "no-expires"
  | "string-expires"
  | "no-refresh"
  | "no-id-token"
  | "no-access"
  | "no-kid"
  | "array-aud"
  | "wrong-aud"
  | "wrong-iss"
  | "refresh-no-rotation";

function createIssuer(key: TestKey) {
  let authorize = "";
  let mode: Mode = "ok";
  let hold = false;
  let releaseHold: (() => void) | undefined;
  let gate = Promise.resolve();
  const presented: string[] = [];
  const forms: string[] = [];
  const headers: Headers[] = [];
  let tokenPosts = 0;
  let lastIdToken = "";
  const fetchImpl: FetchLike = async (input, init) => {
    const url = urlOf(input);
    if (url.startsWith(`${ISSUER}/.well-known/openid-configuration`)) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
        token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (url.startsWith(`${ISSUER}/jwks`)) return json({ keys: [key.jwk] });
    if (init?.method === "POST") {
      const body = typeof init.body === "string" ? init.body : "";
      forms.push(body);
      headers.push(new Headers(init.headers));
      const params = new URLSearchParams(body);
      if (params.get("grant_type") === "refresh_token") {
        const refresh = params.get("refresh_token") ?? "";
        presented.push(refresh);
        tokenPosts += 1;
        if (hold) await gate;
        if (mode === "network") throw new Error("socket down");
        if (mode === "invalid_grant") return json({ error: "invalid_grant" }, 400);
        if (refresh !== REFRESH) return json({ error: "refresh_token_reused" }, 400);
        return json({
          access_token: NEW_ACCESS,
          ...(mode === "refresh-no-rotation" ? {} : { refresh_token: NEW_REFRESH, expires_in: 3600 }),
          token_type: "Bearer",
          scope: SHARING,
        });
      }
      if (mode === "token-network") throw new Error("socket down");
      if (mode === "code-invalid-grant") {
        return json({ error: "invalid_grant", error_description: "Invalid authorization code" }, 400);
      }
      if (mode === "rejected") {
        return json({ error: "invalid_request", error_description: "redirect_uri does not match\nthe registered value" }, 400);
      }
      if (mode === "rejected-html") return new Response("<html>blocked</html>", { status: 403 });
      if (mode === "not-json") return new Response("<html>ok</html>", { status: 200 });
      const nonce = authorize.length === 0 ? "" : (new URL(authorize).searchParams.get("nonce") ?? "");
      const audience = mode === "array-aud" ? [ISSUED, "other-audience"] : mode === "wrong-aud" ? OTHER : ISSUED;
      const token = signIdToken(
        key,
        {
          iss: mode === "wrong-iss" ? "https://issuer.example.com" : ISSUER,
          aud: audience,
          sub: SUBJECT,
          iat: 1_700_000_000,
          exp: Math.floor(Date.now() / 1000) + 3_600,
          nonce: mode === "bad-nonce" ? "not-the-nonce" : nonce,
          email: "hidden@example.com",
          "https://api.openai.com/auth": { chatgpt_plan_type: mode === "free-plan" ? "free" : "plus" },
        },
        mode !== "no-kid",
      );
      lastIdToken = token;
      return json({
        ...(mode === "no-access" ? {} : { access_token: ACCESS }),
        ...(mode === "no-refresh" ? {} : { refresh_token: REFRESH }),
        ...(mode === "no-id-token" ? {} : { id_token: token }),
        ...(mode === "no-expires" ? {} : { expires_in: mode === "string-expires" ? "7200" : 3600 }),
        token_type: "Bearer",
        scope: mode === "no-scope" || mode === "free-plan" ? "openid profile email" : SHARING,
      });
    }
    return json({ error: "no" }, 404);
  };
  return {
    fetch: fetchImpl,
    forms,
    headers,
    presented,
    get tokenPosts() {
      return tokenPosts;
    },
    get lastIdToken() {
      return lastIdToken;
    },
    setAuthorize(url: string) {
      authorize = url;
    },
    authorizeUrl() {
      return authorize;
    },
    setMode(next: Mode) {
      mode = next;
    },
    armHold() {
      hold = true;
      gate = new Promise((resolve) => {
        releaseHold = resolve;
      });
    },
    release() {
      releaseHold?.();
    },
  };
}

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function callbackFor(authorize: string, query: Record<string, string>): string {
  const parsed = new URL(authorize);
  const redirect = parsed.searchParams.get("redirect_uri");
  if (redirect === null) throw new Error("the authorize URL has no redirect");
  const url = new URL(redirect);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

async function signIn(
  issuer: ReturnType<typeof createIssuer>,
  extra: { readonly clientId?: string; readonly hostId?: string; readonly query?: Record<string, string> } = {},
) {
  let authorize = "";
  const credential = await signInWithChatGpt({
    fetch: issuer.fetch,
    issuer: ISSUER,
    hostId: extra.hostId ?? HOST,
    ...(extra.clientId === undefined ? {} : { clientId: extra.clientId }),
    now: new Date(),
    open: (url) => {
      authorize = url;
      issuer.setAuthorize(url);
      return false;
    },
    readPaste: () => {
      const state = new URL(authorize).searchParams.get("state") ?? "";
      return callbackFor(authorize, { code: "test-code", state, client_id: ISSUED, ...extra.query });
    },
  });
  return { credential, authorize };
}

describe("ChatGPT sign-in", () => {
  const key = testKey("RS256", "kid-test");

  it("saves the issued client id and writes no token", async () => {
    const dataDir = await tempDirectory();
    const hostId = await readOrCreateHostId(join(dataDir, SIGNIN_HOST_ID_FILENAME));
    const issuer = createIssuer(key);
    const { credential, authorize } = await signIn(issuer, { hostId });
    const url = new URL(authorize);
    expect(url.searchParams.get("client_id")).toBe("dynamic_agent_client");
    expect(url.searchParams.get("agent_name_hint")).toBe("Classify");
    expect(url.searchParams.get("ext_agent_host_id")).toBe(hostId);
    expect(url.searchParams.get("id_token_hint")).toBeNull();
    expect(credential.clientId).toBe(ISSUED);
    expect(credential.clientId).not.toBe("dynamic_agent_client");
    expect(issuer.forms.some((form) => form.includes("client_secret"))).toBe(false);
    expect(issuer.forms.some((form) => form.includes(encodeURIComponent(ISSUED)))).toBe(true);
    expect(issuer.forms.some((form) => form.includes("dynamic_agent_client"))).toBe(false);
    const tree = (await treeBytes(dataDir)).toString("latin1");
    expect(tree).not.toContain(ACCESS);
    expect(tree).not.toContain(REFRESH);
    expect(tree).not.toContain(issuer.lastIdToken);
    expect(await readdir(dataDir)).toEqual([SIGNIN_HOST_ID_FILENAME]);
  });

  it("refuses a missing sharing scope, a bad state, a bad nonce, and a mismatched client id", async () => {
    const issuer = createIssuer(key);
    issuer.setMode("no-scope");
    await expect(signIn(issuer)).rejects.toMatchObject({ name: "ChatGptSignInError", code: "scope" });
    issuer.setMode("ok");
    await expect(signIn(issuer, { query: { state: "wrong-state" } })).rejects.toMatchObject({ code: "state" });
    issuer.setMode("bad-nonce");
    await expect(signIn(issuer)).rejects.toBeInstanceOf(ChatGptSignInError);
    issuer.setMode("ok");
    await expect(signIn(issuer, { clientId: ISSUED, query: { client_id: OTHER } })).rejects.toMatchObject({
      code: "client",
    });
  });

  it("names the step, status, and OAuth error of each failure without logging secrets", async () => {
    const issuer = createIssuer(key);
    const cases: readonly [Mode, Record<string, unknown>][] = [
      ["token-network", { code: "token", step: "token_request" }],
      [
        "rejected",
        {
          code: "token",
          step: "token_request",
          status: 400,
          oauthError: "invalid_request",
          oauthErrorDescription: "redirect_uri does not match\nthe registered value",
        },
      ],
      ["rejected-html", { code: "token", step: "token_request", status: 403 }],
      ["not-json", { code: "token", step: "token_response", status: 200 }],
      ["no-access", { code: "token", step: "token_response", message: "the token response did not include access_token" }],
      ["no-refresh", { code: "token", step: "token_response", message: "the token response did not include refresh_token" }],
      ["no-id-token", { code: "token", step: "token_response", message: "the token response did not include id_token" }],
      ["bad-nonce", { code: "token", step: "id_token", message: "the ID token nonce is not valid" }],
      ["wrong-aud", { code: "token", step: "id_token", message: "the ID token audience is not valid" }],
      ["wrong-iss", { code: "token", step: "id_token", message: "the ID token issuer is not valid" }],
      ["no-scope", { code: "scope", step: "scope", scopes: ["openid", "profile", "email"] }],
    ];
    for (const [mode, expected] of cases) {
      issuer.setMode(mode);
      const error: unknown = await signIn(issuer).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      expect(error, mode).toBeInstanceOf(ChatGptSignInError);
      expect(error, mode).toMatchObject(expected);
      const line = describeChatGptSignInFailure(error);
      expect(line).toContain(`step=${String(expected.step)}`);
      for (const secret of [ACCESS, REFRESH, "test-code", issuer.lastIdToken]) {
        if (secret.length > 0) expect(line).not.toContain(secret);
      }
      const verifier = new URLSearchParams(issuer.forms.at(-1)).get("code_verifier") ?? "";
      expect(verifier.length).toBeGreaterThan(0);
      expect(line).not.toContain(verifier);
      if (mode === "rejected") {
        expect(line).toContain("status=400");
        expect(line).toContain("error=invalid_request");
        expect(line).toContain('description="redirect_uri does not match the registered value"');
      }
      if (mode === "no-access") expect(line).toContain("fields=expires_in,id_token,refresh_token,scope,token_type");
    }
  });

  it("says a ChatGPT plan cannot be shared when the code exchange is refused or the plan claim is free", async () => {
    const issuer = createIssuer(key);
    issuer.setMode("code-invalid-grant");
    const refused: unknown = await signIn(issuer).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(refused).toMatchObject({
      name: "ChatGptSignInError",
      code: "plan",
      step: "token_request",
      status: 400,
      oauthError: "invalid_grant",
    });
    expect(describeChatGptSignInFailure(refused)).toContain("code=plan");
    issuer.setMode("free-plan");
    await expect(signIn(issuer)).rejects.toMatchObject({ code: "plan", step: "scope", plan: "free" });
    issuer.setMode("no-scope");
    await expect(signIn(issuer)).rejects.toMatchObject({ code: "scope", plan: "plus" });
    expect(chatgptPlanType(issuer.lastIdToken)).toBe("plus");
    expect(chatgptPlanType("not-a-token")).toBeUndefined();
    expect(chatgptPlanType(`a.${base64url(JSON.stringify({ chatgpt_plan_type: "FREE" }))}.c`)).toBe("free");
  });

  it("reports a callback error and description, and a callback without a code", async () => {
    const issuer = createIssuer(key);
    await expect(
      signIn(issuer, { query: { error: "invalid_scope", error_description: "scope not allowed" } }),
    ).rejects.toMatchObject({
      code: "token",
      step: "callback",
      oauthError: "invalid_scope",
      oauthErrorDescription: "scope not allowed",
    });
    await expect(signIn(issuer, { query: { error: "access_denied" } })).rejects.toMatchObject({
      code: "access_denied",
      step: "callback",
    });
    await expect(signIn(issuer, { query: { code: "" } })).rejects.toMatchObject({
      code: "token",
      step: "callback",
      message: "the callback did not include a code",
    });
    expect(issuer.tokenPosts).toBe(0);
    expect(issuer.forms).toEqual([]);
  });

  it("accepts the token shapes opencode accepts", async () => {
    const issuer = createIssuer(key);
    const before = Date.now();
    issuer.setMode("no-expires");
    const missing = await signIn(issuer);
    const expires = Date.parse(missing.credential.expiresAt) - before;
    expect(expires).toBeGreaterThanOrEqual(3_599_000);
    expect(expires).toBeLessThan(3_660_000);
    issuer.setMode("string-expires");
    const text = await signIn(issuer);
    expect(Date.parse(text.credential.expiresAt) - before).toBeGreaterThanOrEqual(7_199_000);
    issuer.setMode("no-kid");
    expect((await signIn(issuer)).credential.subject).toBe(SUBJECT);
    issuer.setMode("array-aud");
    expect((await signIn(issuer)).credential.clientId).toBe(ISSUED);
  });

  it("sends the token request opencode sends", async () => {
    const issuer = createIssuer(key);
    const { authorize } = await signIn(issuer);
    const url = new URL(authorize);
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/api/accounts/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "dynamic_agent_client",
      scope: SHARING,
      resource: "https://api.openai.com/v1",
      code_challenge_method: "S256",
    });
    const redirect = url.searchParams.get("redirect_uri") ?? "";
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    const form = new URLSearchParams(issuer.forms.at(-1));
    expect([...form.keys()].sort()).toEqual(["client_id", "code", "code_verifier", "grant_type", "redirect_uri", "resource"]);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_id")).toBe(ISSUED);
    expect(form.get("redirect_uri")).toBe(redirect);
    expect(form.get("resource")).toBe("https://api.openai.com/v1");
    const sent = issuer.headers.at(-1);
    expect(sent?.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(sent?.get("user-agent")).toBe("Classify");
  });

  it("keeps the refresh token and a default expiry when a refresh does not rotate them", async () => {
    const issuer = createIssuer(key);
    issuer.setMode("refresh-no-rotation");
    const now = new Date();
    const refreshed = await refreshChatGpt({ clientId: ISSUED, refreshToken: REFRESH }, { fetch: issuer.fetch, issuer: ISSUER, now });
    expect(refreshed.accessToken).toBe(NEW_ACCESS);
    expect(refreshed.refreshToken).toBe(REFRESH);
    expect(Date.parse(refreshed.expiresAt) - now.getTime()).toBe(3_600_000);
  });

  it("reuses an issued client id without the registration hint", async () => {
    const issuer = createIssuer(key);
    const { authorize } = await signIn(issuer, { clientId: ISSUED, query: { client_id: ISSUED } });
    const url = new URL(authorize);
    expect(url.searchParams.get("client_id")).toBe(ISSUED);
    expect(url.searchParams.has("agent_name_hint")).toBe(false);
  });
});

async function treeBytes(dir: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(await treeBytes(target));
    else if (entry.isFile()) chunks.push(await readFile(target));
  }
  return Buffer.concat(chunks);
}
