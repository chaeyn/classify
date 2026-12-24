import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { request as httpRequest } from "node:http";
import { describe, expect, it } from "vitest";
import {
  CALLBACK_CSP,
  CALLBACK_SCRIPT,
  CALLBACK_TEXT,
  OAuthError,
  REGISTRATION_SENTINEL,
  pageLanguage,
  callbackPage,
  WEB_TOKENS,
  returnUrlOf,
  type CallbackResult,
  checkState,
  createNonce,
  createPkce,
  createState,
  issuedClientId,
  listenLoopback,
  parseRedirectUrl,
  verifyIdToken,
} from "./index.js";

describe("pkce and state", () => {
  it("builds an S256 challenge without padding", () => {
    const pkce = createPkce();
    const challenge = createHash("sha256").update(pkce.verifier).digest("base64url");
    expect(pkce.challenge).toBe(challenge);
    expect(pkce.verifier).not.toContain("=");
    expect(pkce.challenge).not.toContain("=");
    expect(createState()).not.toBe(createState());
    expect(createNonce()).not.toContain("=");
  });
});

describe("redirect urls", () => {
  const expected = "http://127.0.0.1:8787/auth/callback";

  it("accepts only the loopback callback", () => {
    const url = parseRedirectUrl(`${expected}?code=test-code&state=abc`, expected);
    expect(url.searchParams.get("code")).toBe("test-code");
    expect(() => parseRedirectUrl("http://localhost:8787/auth/callback?code=1", expected)).toThrow(OAuthError);
    expect(() => parseRedirectUrl("https://127.0.0.1:8787/auth/callback?code=1", expected)).toThrow(OAuthError);
    expect(() => parseRedirectUrl("http://127.0.0.1:9/auth/callback?code=1", expected)).toThrow(OAuthError);
    expect(() => parseRedirectUrl("http://user:pass@127.0.0.1:8787/auth/callback", expected)).toThrow(OAuthError);
  });

  it("rejects a state that does not match", () => {
    expect(() => {
      checkState("expected-state", "other-state");
    }).toThrow(OAuthError);
    try {
      checkState("expected-state", "other-state");
    } catch (error) {
      expect(error).toBeInstanceOf(OAuthError);
      expect(error instanceof OAuthError ? error.code : "").toBe("state");
    }
    expect(() => {
      checkState("expected-state", "expected-state");
    }).not.toThrow();
  });
});

describe("issued client ids", () => {
  it("keeps an issued id and never the registration sentinel", () => {
    expect(issuedClientId({ pendingClientId: REGISTRATION_SENTINEL, returnedClientId: "issued-1" })).toBe("issued-1");
    expect(issuedClientId({ pendingClientId: "issued-1" })).toBe("issued-1");
    expect(issuedClientId({ pendingClientId: "issued-1", returnedClientId: "issued-1" })).toBe("issued-1");
    expect(() => issuedClientId({ pendingClientId: REGISTRATION_SENTINEL })).toThrow(OAuthError);
    expect(() => issuedClientId({ pendingClientId: "issued-1", returnedClientId: "issued-2" })).toThrow(OAuthError);
    expect(issuedClientId({ pendingClientId: REGISTRATION_SENTINEL, returnedClientId: "issued-1" })).not.toBe(REGISTRATION_SENTINEL);
  });
});

describe("loopback callback", () => {
  it("answers a callback without echoing the code, and accepts a paste or access_denied", async () => {
    const callback = await listenLoopback({
      path: "/auth/callback",
      timeoutMs: 2_000,
      open: async (redirectUri) => {
        const page = await getText(`${redirectUri}?code=test-code&state=abc`);
        expect(page.status).toBe(200);
        expect(page.body).toContain('data-state="received"');
        expect(page.body).toContain("You can close this tab.");
        expect(page.body).not.toContain("test-code");
        expect(redirectUri.startsWith("http://127.0.0.1:")).toBe(true);
        return true;
      },
    });
    expect(callback.params).toEqual({ code: "test-code", state: "abc" });

    const pastedCallback = await withPaste("code=pasted-code&state=pasted");
    expect(pastedCallback.params).toEqual({ code: "pasted-code", state: "pasted" });
    const denied = await withPaste("error=access_denied&state=pasted");
    expect(denied.params.error).toBe("access_denied");
    expect(denied.params.code).toBeUndefined();
  });
});

describe("callback page", () => {
  it("holds the page until the sign-in result is known and shows it with the Open Classify link", async () => {
    let settle: (result: CallbackResult) => void = () => undefined;
    const result = new Promise<CallbackResult>((resolve) => {
      settle = resolve;
    });
    let page: Promise<Answer> | undefined;
    const callback = await listenLoopback({
      path: "/auth/callback",
      timeoutMs: 2_000,
      page: { returnUrl: "maru://sign-in?to=models", language: "ko", result },
      open: (redirectUri) => {
        page = getText(`${redirectUri}?code=test-code&state=abc`, "en-US");
        return true;
      },
    });
    expect(callback.params.code).toBe("test-code");
    settle({ ok: false, message: "Your plan <can't> be shared.", detail: "HTTP 400" });
    const answer = await page;
    expect(answer?.status).toBe(200);
    expect(answer?.headers["content-security-policy"]).toBe(CALLBACK_CSP);
    expect(answer?.body).toContain('data-state="failed"');
    expect(answer?.body).toContain('<html lang="ko">');
    expect(answer?.body).toContain(CALLBACK_TEXT.ko.failedTitle);
    expect(answer?.body).toContain("Your plan &lt;can&#39;t&gt; be shared.");
    expect(answer?.body).toContain("HTTP 400");
    expect(answer?.body).toContain('href="maru://sign-in?to=models"');
    expect(answer?.body).toContain(CALLBACK_SCRIPT);
    expect(answer?.body).not.toContain("test-code");
  });

  it("shows a neutral page when the result does not come in time, and a failure for a refused callback", async () => {
    let page: Promise<Answer> | undefined;
    await listenLoopback({
      path: "/auth/callback",
      timeoutMs: 2_000,
      pageWaitMs: 20,
      page: { result: new Promise<CallbackResult>(() => undefined) },
      open: (redirectUri) => {
        page = getText(`${redirectUri}?code=test-code&state=abc`, "ko-KR,ko;q=0.9,en;q=0.8");
        return true;
      },
    });
    const late = await page;
    expect(late?.body).toContain('data-state="received"');
    expect(late?.body).toContain(CALLBACK_TEXT.ko.receivedTitle);
    expect(late?.body).not.toContain("<script>");
    await listenLoopback({
      path: "/auth/callback",
      timeoutMs: 2_000,
      open: async (redirectUri) => {
        const refused = await getText(`${redirectUri}?error=access_denied&state=abc`);
        expect(refused.body).toContain('data-state="failed"');
        expect(refused.body).toContain(CALLBACK_TEXT.en.failedTitle);
        return true;
      },
    });
  });

  it("returns the callback while a browser opener still waits for the held page", async () => {
    let settle: (result: CallbackResult) => void = () => undefined;
    const result = new Promise<CallbackResult>((resolve) => {
      settle = resolve;
    });
    let body = "";
    const callback = await listenLoopback({
      path: "/auth/callback",
      timeoutMs: 2_000,
      page: { result },
      open: async (redirectUri) => {
        body = (await getText(`${redirectUri}?code=test-code&state=abc`)).body;
        return true;
      },
    });
    expect(callback.params.state).toBe("abc");
    settle({ ok: true });
    await expect.poll(() => body).toContain('data-state="ok"');
  });

  it("renders success, picks the language, and accepts classify:// and maru:// return links", () => {
    const ok = callbackPage({ state: "ok", language: "en", returnUrl: "classify://sign-in?to=connectors" });
    expect(ok).toContain('data-state="ok"');
    expect(ok).toContain('href="classify://sign-in?to=connectors"');
    expect(ok).toContain(CALLBACK_TEXT.en.okTitle);
    expect(ok).toContain(CALLBACK_TEXT.en.open);
    expect(returnUrlOf("classify://sign-in?to=models")).toBe("classify://sign-in?to=models");
    expect(returnUrlOf("maru://sign-in?to=connectors")).toBe("maru://sign-in?to=connectors");
    const unsafe = callbackPage({ state: "ok", language: "en", returnUrl: "javascript:alert(1)" });
    expect(unsafe).not.toContain("javascript:");
    expect(unsafe).not.toContain("<script>");
    expect(returnUrlOf("https://example.com")).toBeUndefined();
    expect(pageLanguage(undefined)).toBe("en");
    expect(pageLanguage("fr-FR,ko;q=0.5,en;q=0.4")).toBe("ko");
    expect(pageLanguage("en-GB,ko;q=0.9")).toBe("en");
    expect(pageLanguage("ko;q=0,en;q=0.1")).toBe("en");
  });

  it("styles the page only with the shared web token sheet and keeps details collapsed", () => {
    const failed = callbackPage({ state: "failed", language: "en", detail: "HTTP <400>", returnUrl: "maru://sign-in?to=models" });
    expect(failed).toContain(WEB_TOKENS);
    expect(failed.replace(WEB_TOKENS, "")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(failed).toContain(`<details class="detail"><summary>${CALLBACK_TEXT.en.details}</summary>`);
    expect(failed).toContain("HTTP &lt;400&gt;");
    expect(failed).toContain('class="button primary" id="open"');
    expect(failed).not.toMatch(/<link|@import|url\(/);
  });
});

type Answer = { readonly status: number; readonly body: string; readonly headers: Record<string, string | string[] | undefined> };

function withPaste(query: string): ReturnType<typeof listenLoopback> {
  let redirect = "";
  return listenLoopback({
    path: "/auth/callback",
    timeoutMs: 2_000,
    open: (redirectUri) => {
      redirect = redirectUri;
      return false;
    },
    readPaste: () => {
      const url = new URL(redirect);
      const extra = new URLSearchParams(query);
      extra.forEach((value, key) => {
        url.searchParams.set(key, value);
      });
      return Promise.resolve(url.toString());
    },
  });
}

function getText(url: string, language?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers: language === undefined ? {} : { "accept-language": language } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: response.headers });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

describe("ID tokens without a key id", () => {
  const now = new Date(1_700_000_100_000);
  const payload = { iss: "https://issuer.example.com", aud: "client-a", sub: "subject-a", iat: 1_700_000_000, exp: 1_700_003_600 };

  function rsaKey(kid: string) {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return { privateKey: pair.privateKey, jwk: { ...pair.publicKey.export({ format: "jwk" }), kid, alg: "RS256" } };
  }

  function sign(privateKey: ReturnType<typeof rsaKey>["privateKey"]): string {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${body}`);
    signer.end();
    return `${header}.${body}.${signer.sign(privateKey).toString("base64url")}`;
  }

  it("tries every published key and still refuses a token no key signed", () => {
    const signing = rsaKey("kid-a");
    const other = rsaKey("kid-b");
    const options = { issuer: payload.iss, audience: payload.aud, now };
    expect(verifyIdToken(sign(signing.privateKey), { ...options, keys: [other.jwk, signing.jwk] }).sub).toBe("subject-a");
    expect(() => verifyIdToken(sign(signing.privateKey), { ...options, keys: [other.jwk] })).toThrow(
      "the ID token signature is not valid",
    );
    expect(() => verifyIdToken(sign(signing.privateKey), { ...options, keys: [] })).toThrow(
      "the ID token key is not published",
    );
  });
});
