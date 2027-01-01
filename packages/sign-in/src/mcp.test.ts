import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CLIENT_METADATA_URL,
  GOOGLE_PERSONAL_CLIENT_URL,
  OAuthError,
  SignInError,
  clientMetadataUrl,
  googleDefaultClient,
  googleScope,
  googleWorkspaceProduct,
  parseClientMetadata,
  refreshConnector,
  reportedAccount,
  signInConnector,
  type ConnectorCredential,
} from "./index.js";

const NOW = new Date("2026-11-19T00:00:00.000Z");
const METADATA_URL = "https://example.com/oauth/client-metadata.json";
const GATEWAY_CLIENT_ID = "https://google.maru.chaeyn.com/oauth/client-metadata.json";

describe("client metadata", () => {
  it("signs in new connections with the document on the project site", async () => {
    vi.stubEnv("MARU_OAUTH_CLIENT_METADATA_URL", "");
    const fake = await startIssuer({ metadataDocument: true });
    try {
      const result = await signInConnector({
        serverUrl: fake.origin,
        fetch,
        now: NOW,
        clientMetadataUrl: clientMetadataUrl(process.env),
        open: async (authorizeUrl) => {
          await fetch(callbackUrl(authorizeUrl, fake.origin, "browser-code"));
          return true;
        },
      });
      expect(result).toMatchObject({
        ok: true,
        client: "document",
        credential: { clientId: "https://maru.chaeyn.com/oauth/client-metadata.json" },
      });
    } finally {
      await fake.close();
      vi.unstubAllEnvs();
    }
  });

  it("reads the default url and only loopback redirects", () => {
    expect(clientMetadataUrl({})).toBe(DEFAULT_CLIENT_METADATA_URL);
    expect(clientMetadataUrl({ MARU_OAUTH_CLIENT_METADATA_URL: METADATA_URL })).toBe(METADATA_URL);
    expect(clientMetadataUrl({ MARU_OAUTH_CLIENT_METADATA_URL: "" })).toBe(DEFAULT_CLIENT_METADATA_URL);
    const parsed = parseClientMetadata({
      client_id: METADATA_URL,
      redirect_uris: ["http://127.0.0.1/oauth/callback", "http://localhost:4180/oauth/callback"],
    });
    expect(parsed).toEqual({
      clientId: METADATA_URL,
      redirectUris: ["http://127.0.0.1/oauth/callback", "http://localhost:4180/oauth/callback"],
    });
    expect(() => parseClientMetadata({ redirect_uris: ["http://127.0.0.1/oauth/callback"] })).toThrow(OAuthError);
    expect(() => parseClientMetadata({ client_id: "client", client_secret: "secret", redirect_uris: ["http://127.0.0.1/cb"] })).toThrow(OAuthError);
    expect(() => parseClientMetadata({ client_id: "client", redirect_uris: ["https://example.com/callback"] })).toThrow(OAuthError);
    expect(() => parseClientMetadata({ client_id: "client", redirect_uris: ["http://127.0.0.1.example.com/callback"] })).toThrow(OAuthError);
  });

  it("keeps a lowercase mailbox and drops anything else", () => {
    expect(reportedAccount(" School@Example.com ")).toBe("school@example.com");
    expect(reportedAccount("not-an-email")).toBeNull();
    expect(reportedAccount(null)).toBeNull();
  });
});

describe("connector sign-in", () => {
  it("uses a typed client and does not register", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      const result = await signIn(fake, { clientId: "preset-client", clientSecret: "preset-secret" });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.credential.clientId).toBe("preset-client");
      expect(result.credential.clientSecret).toBe("preset-secret");
      expect(result.credential.accessToken).toBe("access-1");
      expect(result.credential.refreshToken).toBe("refresh-1");
      expect(result.credential.expiresAt).toBe("2026-11-19T00:01:30.000Z");
      expect(result.credential.scopes).toEqual(["read", "write"]);
      expect(result.credential.issuer).toBe(fake.origin);
      expect(result.credential.tokenEndpoint).toBe(`${fake.origin}/token`);
      expect(fake.counts.register).toBe(0);
      expect(fake.counts.token).toBe(1);
    } finally {
      await fake.close();
    }
  });

  it("keeps every scope a Cloudflare-sized grant names", async () => {
    const granted = Array.from({ length: 405 }, (_, index) => `account.${String(index)}:read`);
    const fake = await startIssuer({ registration: true, granted });
    try {
      const credential = await signedCredential(fake);
      expect(credential.scopes).toEqual(granted);
    } finally {
      await fake.close();
    }
  });

  it("keeps the first 1024 scopes when a grant names more, and drops a scope too long to store", async () => {
    const granted = ["x".repeat(257), ...Array.from({ length: 1100 }, (_, index) => `scope.${String(index)}`)];
    const fake = await startIssuer({ registration: true, granted });
    try {
      const credential = await signedCredential(fake);
      expect(credential.scopes).toEqual(granted.slice(1, 1025));
    } finally {
      await fake.close();
    }
  });

  it("uses a metadata document and does not register", async () => {
    const fake = await startIssuer({ metadataDocument: true });
    try {
      const result = await signIn(fake, { clientMetadataUrl: METADATA_URL });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.credential.clientId).toBe(METADATA_URL);
      expect(result.credential.clientSecret).toBeUndefined();
      expect(fake.counts.register).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("keeps the client id issued by dynamic registration", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      const result = await signIn(fake, {});
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.credential.clientId).toBe("issued-client");
      expect(result.credential.clientSecret).toBeUndefined();
      expect(fake.counts.register).toBe(1);
    } finally {
      await fake.close();
    }
  });

  it("returns needs_client when the server offers neither registration path", async () => {
    const fake = await startIssuer({});
    let opened = false;
    try {
      const result = await signIn(fake, {
        open: () => {
          opened = true;
          return false;
        },
      });
      expect(result).toEqual({ ok: false, reason: "needs_client" });
      expect(opened).toBe(false);
      expect(fake.counts.register).toBe(0);
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("returns registration_refused when dynamic registration answers 403", async () => {
    const fake = await startIssuer({ registration: true, registrationStatus: 403 });
    let opened = false;
    try {
      const result = await signIn(fake, {
        open: () => {
          opened = true;
          return true;
        },
      });
      expect(result).toEqual({ ok: false, reason: "registration_refused", status: 403 });
      expect(opened).toBe(false);
      expect(fake.counts.register).toBe(1);
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("still throws for a registration failure other than 403", async () => {
    const fake = await startIssuer({ registration: true, registrationStatus: 500 });
    try {
      await expect(signIn(fake, {})).rejects.toMatchObject({ status: 500 });
    } finally {
      await fake.close();
    }
  });

  it("throws when the server does not advertise S256", async () => {
    const fake = await startIssuer({ s256: false, registration: true });
    try {
      await expect(signIn(fake, { clientId: "preset-client" })).rejects.toBeInstanceOf(SignInError);
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("throws when metadata is missing", async () => {
    const fake = await startIssuer({ metadata: false });
    try {
      await expect(signIn(fake, { clientId: "preset-client" })).rejects.toBeInstanceOf(SignInError);
    } finally {
      await fake.close();
    }
  });

  it("throws when the callback iss does not match", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      await expect(signIn(fake, { clientId: "preset-client", iss: "https://other.example" })).rejects.toMatchObject({
        name: "OAuthError",
        code: "token",
      });
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("records the mailbox on the token response and keeps it across a refresh that omits it", async () => {
    const named = await startIssuer({ registration: true, email: "School@Example.com" });
    try {
      const result = await signIn(named, { clientId: "preset-client" });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.credential.account).toBe("school@example.com");
    } finally {
      await named.close();
    }
    const plain = await startIssuer({ registration: true });
    try {
      const refreshed = await refreshConnector(
        {
          issuer: plain.origin,
          tokenEndpoint: `${plain.origin}/token`,
          clientId: "preset-client",
          accessToken: "access-1",
          refreshToken: "refresh-1",
          expiresAt: "2026-11-19T00:01:30.000Z",
          scopes: ["read"],
          resource: plain.origin,
          account: "home@example.com",
        },
        { fetch, now: NOW },
      );
      expect(refreshed).toMatchObject({
        ok: true,
        credential: { accessToken: "access-2", account: "home@example.com" },
      });
    } finally {
      await plain.close();
    }
  });

  it("throws when the callback state does not match", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      await expect(signIn(fake, { clientId: "preset-client", state: "wrong-state" })).rejects.toMatchObject({
        name: "OAuthError",
        code: "state",
      });
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("accepts a pasted callback when the browser does not open", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      let seen = "";
      const result = await signInConnector({
        serverUrl: fake.origin,
        fetch,
        now: NOW,
        scope: "read write",
        clientId: "preset-client",
        open: (authorizeUrl) => {
          seen = authorizeUrl;
          const url = new URL(authorizeUrl);
          expect(url.searchParams.get("code_challenge_method")).toBe("S256");
          expect(url.searchParams.get("redirect_uri")).toContain("/oauth/callback");
          return false;
        },
        readPaste: () => callbackUrl(seen, fake.origin, "pasted-code"),
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.credential.accessToken).toBe("access-1");
      expect(result.credential.refreshToken).toBe("refresh-1");
      expect(result.credential.account).toBeUndefined();
      expect(seen.startsWith(`${fake.origin}/authorize`)).toBe(true);
    } finally {
      await fake.close();
    }
  });
});

describe("Google Workspace MCP", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("knows only the official endpoints", () => {
    expect(googleWorkspaceProduct("https://gmailmcp.googleapis.com/mcp/v1")).toBe("gmail");
    expect(googleWorkspaceProduct("https://calendarmcp.googleapis.com/mcp/v1self")).toBe("calendar");
    expect(googleWorkspaceProduct("https://drivemcp.googleapis.com/mcp/v1/")).toBe("drive");
    expect(googleWorkspaceProduct("https://docsmcp.googleapis.com/mcp/v1self")).toBe("docs");
    expect(googleWorkspaceProduct("https://sheetsmcp.googleapis.com/mcp/v1self")).toBe("sheets");
    expect(googleWorkspaceProduct("https://slidesmcp.googleapis.com/mcp/v1self")).toBe("slides");
    expect(googleWorkspaceProduct("https://people.googleapis.com/mcp/v1")).toBe("people");
    expect(googleWorkspaceProduct("http://gmailmcp.googleapis.com/mcp/v1")).toBeNull();
    expect(googleWorkspaceProduct("https://gmailmcp.googleapis.com.example.com/mcp/v1")).toBeNull();
    expect(googleWorkspaceProduct("https://gmailmcp.googleapis.com/other")).toBeNull();
    expect(googleWorkspaceProduct("https://google.maru.chaeyn.com/mcp/gmail")).toBeNull();
    expect(new URL(GOOGLE_PERSONAL_CLIENT_URL).searchParams.get("isAgent")).toBe("true");
    expect(new URL(GOOGLE_PERSONAL_CLIENT_URL).searchParams.get("clientType")).toBe("desktop");
  });

  it("asks for the product's scopes and keeps earlier Google scopes only", () => {
    const scope = googleScope("drive", "gmail https://www.googleapis.com/auth/drive.metadata.readonly openid");
    expect(scope.split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
    ]);
  });

  it("asks for the Docs, Sheets, and Slides scopes with any earlier Google scopes", () => {
    expect(googleScope("docs", undefined).split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/documents.readonly",
      "https://www.googleapis.com/auth/documents",
    ]);
    expect(googleScope("sheets", "https://www.googleapis.com/auth/gmail.readonly")).toEqual(
      [
        "openid",
        "email",
        "https://www.googleapis.com/auth/drive.readonly",
        "https://www.googleapis.com/auth/drive.file",
        "https://www.googleapis.com/auth/spreadsheets.readonly",
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/gmail.readonly",
      ].join(" "),
    );
    expect(googleScope("slides", "openid email https://www.googleapis.com/auth/drive.metadata.readonly").split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/presentations.readonly",
      "https://www.googleapis.com/auth/presentations",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
    ]);
  });

  it("signs in to Docs, Sheets, and Slides with one click and with the person's own client", async () => {
    vi.stubEnv("MARU_GOOGLE_CLIENT_ID", "maru-client.apps.googleusercontent.com");
    vi.stubEnv("MARU_GOOGLE_CLIENT_SECRET", "maru-desktop-secret");
    const products = [
      {
        product: "docs",
        serverUrl: "https://docsmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/documents.readonly",
          "https://www.googleapis.com/auth/documents",
        ],
      },
      {
        product: "sheets",
        serverUrl: "https://sheetsmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/spreadsheets.readonly",
          "https://www.googleapis.com/auth/spreadsheets",
        ],
      },
      {
        product: "slides",
        serverUrl: "https://slidesmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/presentations.readonly",
          "https://www.googleapis.com/auth/presentations",
        ],
      },
    ] as const;
    for (const item of products) {
      const google = fakeGoogle(item.serverUrl);
      const authorizeUrls: string[] = [];
      const open = async (authorizeUrl: string) => {
        authorizeUrls.push(authorizeUrl);
        await fetch(callbackUrl(authorizeUrl, GOOGLE_ISSUER, "google-code"));
        return true;
      };
      const oneClick = await signInConnector({ serverUrl: item.serverUrl, fetch: google.fetch, now: NOW, open });
      expect(oneClick.ok, item.product).toBe(true);
      if (!oneClick.ok) continue;
      expect(oneClick.client, item.product).toBe("typed");
      expect(oneClick.credential, item.product).toMatchObject({
        clientId: "maru-client.apps.googleusercontent.com",
        clientSecret: "maru-desktop-secret",
        account: "school@example.com",
        resource: item.serverUrl,
      });
      const own = await signInConnector({
        serverUrl: item.serverUrl,
        fetch: google.fetch,
        now: NOW,
        clientId: "own-client.apps.googleusercontent.com",
        clientSecret: "own-secret",
        open,
      });
      expect(own.ok, item.product).toBe(true);
      if (!own.ok) continue;
      expect(own.credential, item.product).toMatchObject({
        clientId: "own-client.apps.googleusercontent.com",
        clientSecret: "own-secret",
        account: "school@example.com",
        resource: item.serverUrl,
      });
      expect(authorizeUrls, item.product).toHaveLength(2);
      for (const authorizeUrl of authorizeUrls) {
        const authorize = new URL(authorizeUrl);
        expect(authorize.searchParams.get("scope")?.split(" "), item.product).toEqual([...item.scopes]);
        expect(authorize.searchParams.get("resource"), item.product).toBe(item.serverUrl);
        expect(authorize.searchParams.get("access_type"), item.product).toBe("offline");
        expect(authorize.searchParams.get("prompt"), item.product).toBe("select_account consent");
        expect(authorize.searchParams.get("code_challenge_method"), item.product).toBe("S256");
      }
    }
  });

  it("needs the person's own client when the build ships no Google client, because Google offers no registration", async () => {
    vi.stubEnv("MARU_GOOGLE_CLIENT_ID", "");
    vi.stubEnv("MARU_GOOGLE_CLIENT_SECRET", "");
    expect(googleDefaultClient()).toBeNull();
    const google = fakeGoogle();
    let opened = false;
    const result = await signInConnector({
      serverUrl: GMAIL_MCP,
      fetch: google.fetch,
      now: NOW,
      open: () => {
        opened = true;
        return true;
      },
    });
    expect(result).toEqual({ ok: false, reason: "needs_client" });
    expect(opened).toBe(false);
    expect(google.tokenRequests).toHaveLength(0);
  });

  it("reads the default client from the environment before the shipped file, and needs both values", () => {
    const shipped = { clientId: "shipped-client.apps.googleusercontent.com", clientSecret: "shipped-secret" };
    expect(googleDefaultClient({}, shipped)).toEqual(shipped);
    expect(googleDefaultClient({}, { clientId: "", clientSecret: "" })).toBeNull();
    expect(googleDefaultClient({}, { clientId: "only-id", clientSecret: "" })).toBeNull();
    expect(
      googleDefaultClient({ MARU_GOOGLE_CLIENT_ID: " env-client ", MARU_GOOGLE_CLIENT_SECRET: "env-secret" }, shipped),
    ).toEqual({ clientId: "env-client", clientSecret: "env-secret" });
  });

  it("signs in with one click through the default client, for several accounts, and keeps a typed client first", async () => {
    vi.stubEnv("MARU_GOOGLE_CLIENT_ID", "maru-client.apps.googleusercontent.com");
    vi.stubEnv("MARU_GOOGLE_CLIENT_SECRET", "maru-desktop-secret");
    const google = fakeGoogle();
    const clients: (string | null)[] = [];
    const signIn = (extra: { clientId?: string; clientSecret?: string }) =>
      signInConnector({
        serverUrl: GMAIL_MCP,
        fetch: google.fetch,
        now: NOW,
        ...extra,
        open: async (authorizeUrl) => {
          clients.push(new URL(authorizeUrl).searchParams.get("client_id"));
          await fetch(callbackUrl(authorizeUrl, GOOGLE_ISSUER, "google-code"));
          return true;
        },
      });
    const first = await signIn({});
    const second = await signIn({});
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok) return;
    expect(first.credential).toMatchObject({
      clientId: "maru-client.apps.googleusercontent.com",
      clientSecret: "maru-desktop-secret",
      account: "school@example.com",
    });
    const again = await signIn({ clientId: "maru-client.apps.googleusercontent.com" });
    expect(again.ok && again.credential.clientSecret).toBe("maru-desktop-secret");
    const own = await signIn({ clientId: "own-client.apps.googleusercontent.com", clientSecret: "own-secret" });
    expect(own.ok && own.credential).toMatchObject({ clientId: "own-client.apps.googleusercontent.com", clientSecret: "own-secret" });
    expect(clients).toEqual([
      "maru-client.apps.googleusercontent.com",
      "maru-client.apps.googleusercontent.com",
      "maru-client.apps.googleusercontent.com",
      "own-client.apps.googleusercontent.com",
    ]);
    const secrets = google.tokenRequests.map((params) => params.get("client_secret"));
    const basic = google.tokenAuthorization.filter((value) => value.length > 0);
    expect(secrets.includes("maru-desktop-secret") || basic.length > 0).toBe(true);
  });

  it("signs in with an agentic client for offline access and names the account from the id token", async () => {
    const google = fakeGoogle();
    let authorize: URL | undefined;
    const result = await signInConnector({
      serverUrl: GMAIL_MCP,
      fetch: google.fetch,
      now: NOW,
      clientId: "test-client.apps.googleusercontent.com",
      clientSecret: "test-secret",
      open: async (authorizeUrl) => {
        authorize = new URL(authorizeUrl);
        await fetch(callbackUrl(authorizeUrl, GOOGLE_ISSUER, "google-code"));
        return true;
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || authorize === undefined) return;
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("access_type")).toBe("offline");
    expect(authorize.searchParams.get("prompt")).toBe("select_account consent");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("resource")).toBe(GMAIL_MCP);
    expect(authorize.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/gmail.modify",
    ]);
    expect(google.tokenRequests[0]?.get("client_secret") ?? google.tokenAuthorization[0]).toBeTruthy();
    expect(result.client).toBe("typed");
    expect(result.credential).toMatchObject({
      issuer: GOOGLE_ISSUER,
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      clientId: "test-client.apps.googleusercontent.com",
      clientSecret: "test-secret",
      refreshToken: "google-refresh",
      resource: GMAIL_MCP,
      account: "school@example.com",
    });
    const refreshed = await refreshConnector(result.credential, { fetch: google.fetch, now: NOW });
    expect(refreshed).toMatchObject({
      ok: true,
      credential: { accessToken: "google-access-2", refreshToken: "google-refresh", account: "school@example.com" },
    });
  });

  it("signs in to all six official products with one click and their product scopes", async () => {
    vi.stubEnv("MARU_GOOGLE_CLIENT_ID", "maru-client.apps.googleusercontent.com");
    vi.stubEnv("MARU_GOOGLE_CLIENT_SECRET", "maru-desktop-secret");
    const products = [
      {
        serverUrl: "https://gmailmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/gmail.compose",
          "https://www.googleapis.com/auth/gmail.modify",
        ],
      },
      {
        serverUrl: "https://calendarmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
          "https://www.googleapis.com/auth/calendar.events.freebusy",
          "https://www.googleapis.com/auth/calendar.events.readonly",
          "https://www.googleapis.com/auth/calendar.events",
        ],
      },
      {
        serverUrl: "https://drivemcp.googleapis.com/mcp/v1",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
        ],
      },
      {
        serverUrl: "https://docsmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/documents.readonly",
          "https://www.googleapis.com/auth/documents",
        ],
      },
      {
        serverUrl: "https://sheetsmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/spreadsheets.readonly",
          "https://www.googleapis.com/auth/spreadsheets",
        ],
      },
      {
        serverUrl: "https://slidesmcp.googleapis.com/mcp/v1self",
        scopes: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/drive.readonly",
          "https://www.googleapis.com/auth/drive.file",
          "https://www.googleapis.com/auth/presentations.readonly",
          "https://www.googleapis.com/auth/presentations",
        ],
      },
    ];
    for (const item of products) {
      const google = fakeGoogle(item.serverUrl);
      let authorize: URL | undefined;
      const result = await signInConnector({
        serverUrl: item.serverUrl,
        fetch: google.fetch,
        now: NOW,
        open: async (authorizeUrl) => {
          authorize = new URL(authorizeUrl);
          await fetch(callbackUrl(authorizeUrl, GOOGLE_ISSUER, "google-code"));
          return true;
        },
      });
      expect(result.ok, item.serverUrl).toBe(true);
      if (!result.ok || authorize === undefined) continue;
      expect(result.client, item.serverUrl).toBe("typed");
      expect(result.credential, item.serverUrl).toMatchObject({
        clientId: "maru-client.apps.googleusercontent.com",
        clientSecret: "maru-desktop-secret",
        resource: item.serverUrl,
        account: "school@example.com",
      });
      expect(authorize.searchParams.get("scope")?.split(" "), item.serverUrl).toEqual(item.scopes);
      expect(authorize.searchParams.get("resource"), item.serverUrl).toBe(item.serverUrl);
      expect(authorize.searchParams.get("access_type"), item.serverUrl).toBe("offline");
      expect(authorize.searchParams.get("prompt"), item.serverUrl).toBe("select_account consent");
    }
  });

  it("reports needs_client for all six products when the build ships no default client", async () => {
    vi.stubEnv("MARU_GOOGLE_CLIENT_ID", "");
    vi.stubEnv("MARU_GOOGLE_CLIENT_SECRET", "");
    for (const serverUrl of [
      "https://gmailmcp.googleapis.com/mcp/v1self",
      "https://calendarmcp.googleapis.com/mcp/v1self",
      "https://drivemcp.googleapis.com/mcp/v1",
      "https://docsmcp.googleapis.com/mcp/v1self",
      "https://sheetsmcp.googleapis.com/mcp/v1self",
      "https://slidesmcp.googleapis.com/mcp/v1self",
    ]) {
      const google = fakeGoogle(serverUrl);
      let opened = false;
      const result = await signInConnector({
        serverUrl,
        fetch: google.fetch,
        now: NOW,
        open: () => {
          opened = true;
          return true;
        },
      });
      expect(result, serverUrl).toEqual({ ok: false, reason: "needs_client" });
      expect(opened, serverUrl).toBe(false);
      expect(google.tokenRequests, serverUrl).toHaveLength(0);
    }
  });
});

const GMAIL_MCP = "https://gmailmcp.googleapis.com/mcp/v1";
const GOOGLE_ISSUER = "https://accounts.google.com";

function fakeGoogle(serverUrl: string = GMAIL_MCP): { fetch: typeof fetch; tokenRequests: URLSearchParams[]; tokenAuthorization: string[] } {
  const tokenRequests: URLSearchParams[] = [];
  const tokenAuthorization: string[] = [];
  const server = new URL(serverUrl);
  const resourceMetadata = `${server.origin}/.well-known/oauth-protected-resource${server.pathname.replace(/\/+$/, "")}`;
  const idToken = [
    Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
    Buffer.from(JSON.stringify({ iss: GOOGLE_ISSUER, email: "School@Example.com", email_verified: true })).toString("base64url"),
    "signature",
  ].join(".");
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "127.0.0.1") return fetch(input, init);
    if (url.href === resourceMetadata) {
      return Response.json({
        resource: serverUrl,
        authorization_servers: [`${GOOGLE_ISSUER}/`],
        bearer_methods_supported: ["header"],
        scopes_supported: ["https://mail.google.com/", "https://www.googleapis.com/auth/gmail.readonly"],
      });
    }
    if (url.hostname === "accounts.google.com" && url.pathname.startsWith("/.well-known/")) {
      return Response.json({
        issuer: GOOGLE_ISSUER,
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: "https://oauth2.googleapis.com/token",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["plain", "S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url.href === "https://oauth2.googleapis.com/token" && init?.method === "POST") {
      const params = new URLSearchParams(typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : "");
      tokenRequests.push(params);
      tokenAuthorization.push(new Headers(init.headers).get("authorization") ?? "");
      const refresh = params.get("grant_type") === "refresh_token";
      return Response.json({
        access_token: refresh ? "google-access-2" : "google-access-1",
        token_type: "Bearer",
        expires_in: 3599,
        ...(refresh ? {} : { refresh_token: "google-refresh" }),
        scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly",
        id_token: idToken,
      });
    }
    return new Response("", { status: 404 });
  };
  return { fetch: fakeFetch, tokenRequests, tokenAuthorization };
}

describe("client metadata document fallback", () => {
  it("signs in with a served document at a Notion-like server", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    const logs: string[] = [];
    try {
      const result = await notionLike(fake, site.fetch, logs);
      expect(result).toMatchObject({ ok: true, client: "document", credential: { clientId: METADATA_URL } });
      expect(fake.counts.register).toBe(0);
      expect(site.reads).toBeGreaterThanOrEqual(2);
      expect(logs).toEqual(["signed in with the client metadata document"]);
    } finally {
      await fake.close();
    }
  });

  it("registers a client when the document cannot be read", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true });
    const site = documentSite(null);
    const logs: string[] = [];
    try {
      const result = await notionLike(fake, site.fetch, logs);
      expect(result).toMatchObject({ ok: true, client: "registered", credential: { clientId: "issued-client" } });
      expect(fake.counts.register).toBe(1);
      expect(logs[0]).toContain("could not be read");
      expect(logs.at(-1)).toBe("signed in with a registered client");
    } finally {
      await fake.close();
    }
  });

  it("registers a client when the authorize step refuses the document", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    const logs: string[] = [];
    let opens = 0;
    try {
      const result = await notionLike(fake, site.fetch, logs, () => {
        opens += 1;
        return opens === 1 ? "invalid_client" : undefined;
      });
      expect(result).toMatchObject({ ok: true, client: "registered", credential: { clientId: "issued-client" } });
      expect(opens).toBe(2);
      expect(fake.counts.register).toBe(1);
      expect(fake.counts.token).toBe(1);
      expect(logs.some((line) => line.includes("refused the client metadata document"))).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it("returns registration_refused when the document is refused and registration answers 403", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true, registrationStatus: 403 });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    try {
      const result = await notionLike(fake, site.fetch, [], () => "invalid_client");
      expect(result).toEqual({ ok: false, reason: "registration_refused", status: 403 });
      expect(fake.counts.register).toBe(1);
      expect(fake.counts.token).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("registers a client when the token endpoint refuses the document", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true, refuseDocumentToken: true });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    try {
      const result = await notionLike(fake, site.fetch, []);
      expect(result).toMatchObject({ ok: true, client: "registered", credential: { clientId: "issued-client" } });
      expect(fake.counts.register).toBe(1);
    } finally {
      await fake.close();
    }
  });

  it("does not register when the server refuses the document and offers no registration", async () => {
    const fake = await startIssuer({ metadataDocument: true });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    try {
      await expect(notionLike(fake, site.fetch, [], () => "invalid_client")).rejects.toMatchObject({ code: "client" });
      expect(fake.counts.register).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it("does not fall back on a callback error unrelated to the client", async () => {
    const fake = await startIssuer({ metadataDocument: true, registration: true });
    const site = documentSite({ client_id: METADATA_URL, redirect_uris: ["http://127.0.0.1/oauth/callback"] });
    try {
      await expect(notionLike(fake, site.fetch, [], () => "access_denied")).rejects.toMatchObject({ code: "redirect" });
      expect(fake.counts.register).toBe(0);
    } finally {
      await fake.close();
    }
  });
});

describe("connector refresh", () => {
  it("stores the rotated refresh token", async () => {
    const fake = await startIssuer({ registration: true });
    try {
      const signed = await signIn(fake, { clientId: "preset-client" });
      if (!signed.ok) throw new Error("sign-in failed");
      const refreshed = await refreshConnector(signed.credential, { fetch, now: NOW });
      expect(refreshed).toEqual({
        ok: true,
        credential: {
          ...signed.credential,
          accessToken: "access-2",
          refreshToken: "refresh-2",
        },
      });
    } finally {
      await fake.close();
    }
  });

  it("treats invalid_grant and invalid_client as final", async () => {
    const grant = await startIssuer({ registration: true, refreshError: "invalid_grant" });
    const client = await startIssuer({ registration: true, refreshError: "invalid_client" });
    try {
      const grantCredential = await signedCredential(grant);
      const clientCredential = await signedCredential(client);
      expect(await refreshConnector(grantCredential, { fetch, now: NOW })).toEqual({
        ok: false,
        final: true,
        code: "invalid_grant",
      });
      expect(await refreshConnector(clientCredential, { fetch, now: NOW })).toEqual({
        ok: false,
        final: true,
        code: "invalid_client",
      });
    } finally {
      await grant.close();
      await client.close();
    }
  });

  it("refreshes a saved connection with the client id it signed in with", async () => {
    const sent: string[] = [];
    const credential: ConnectorCredential = {
      issuer: "https://issuer.example",
      tokenEndpoint: "https://issuer.example/token",
      clientId: GATEWAY_CLIENT_ID,
      accessToken: "access-old",
      refreshToken: "refresh-old",
      expiresAt: NOW.toISOString(),
      scopes: ["read"],
      resource: "https://mcp.example",
    };
    const result = await refreshConnector(credential, {
      fetch: (_url, init) => {
        const body = init?.body;
        sent.push(body instanceof URLSearchParams ? (body.get("client_id") ?? "") : "");
        return Promise.resolve(
          Response.json({ access_token: "access-new", token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-new" }),
        );
      },
      now: NOW,
    });
    expect(sent).toEqual([GATEWAY_CLIENT_ID]);
    expect(result).toMatchObject({ ok: true, credential: { clientId: GATEWAY_CLIENT_ID, accessToken: "access-new" } });
  });

  it("reports a rejected fetch as a network failure", async () => {
    const credential: ConnectorCredential = {
      issuer: "https://issuer.example",
      tokenEndpoint: "https://issuer.example/token",
      clientId: "client-1",
      accessToken: "access-old",
      refreshToken: "refresh-old",
      expiresAt: NOW.toISOString(),
      scopes: ["read"],
      resource: "https://mcp.example",
    };
    const result = await refreshConnector(credential, {
      fetch: () => Promise.reject(new TypeError("network down")),
      now: NOW,
    });
    expect(result).toEqual({ ok: false, final: false, code: "network" });
  });
});

function signIn(
  fake: Issuer,
  input: {
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly clientMetadataUrl?: string;
    readonly iss?: string;
    readonly state?: string;
    readonly open?: (authorizeUrl: string) => boolean;
  },
): ReturnType<typeof signInConnector> {
  return signInConnector({
    serverUrl: fake.origin,
    fetch,
    now: NOW,
    scope: "read write",
    ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
    ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
    ...(input.clientMetadataUrl === undefined ? {} : { clientMetadataUrl: input.clientMetadataUrl }),
    open: async (authorizeUrl) => {
      if (input.open !== undefined) return input.open(authorizeUrl);
      await fetch(callbackUrl(authorizeUrl, fake.origin, "browser-code", input.iss, input.state));
      return true;
    },
  });
}

type DocumentSite = { readonly fetch: typeof fetch; reads: number };

function documentSite(document: Record<string, unknown> | null): DocumentSite {
  const site: DocumentSite = {
    reads: 0,
    fetch: (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== METADATA_URL) return fetch(input, init);
      site.reads += 1;
      return Promise.resolve(document === null ? new Response("", { status: 404 }) : Response.json(document));
    },
  };
  return site;
}

function notionLike(
  fake: Issuer,
  fetchFn: typeof fetch,
  logs: string[],
  refuse?: () => string | undefined,
): ReturnType<typeof signInConnector> {
  return signInConnector({
    serverUrl: fake.origin,
    fetch: fetchFn,
    now: NOW,
    scope: "read write",
    clientMetadataUrl: METADATA_URL,
    log: (line) => {
      logs.push(line);
    },
    open: async (authorizeUrl) => {
      const authorize = new URL(authorizeUrl);
      const clientId = authorize.searchParams.get("client_id") ?? "";
      const error = refuse?.() ?? (clientId.startsWith("https://") ? await documentError(fetchFn, clientId) : undefined);
      const callback = new URL(callbackUrl(authorizeUrl, fake.origin, "browser-code"));
      if (error !== undefined) {
        callback.searchParams.delete("code");
        callback.searchParams.set("error", error);
      }
      await fetch(callback);
      return true;
    },
  });
}

async function documentError(fetchFn: typeof fetch, clientId: string): Promise<string | undefined> {
  const response = await fetchFn(clientId);
  if (!response.ok) return "invalid_client";
  try {
    return parseClientMetadata(await response.json()).clientId === clientId ? undefined : "invalid_client";
  } catch {
    return "invalid_client";
  }
}

function callbackUrl(authorizeUrl: string, issuer: string, code: string, iss?: string, state?: string): string {
  const authorize = new URL(authorizeUrl);
  const redirect = authorize.searchParams.get("redirect_uri");
  if (redirect === null) throw new Error("missing redirect");
  const url = new URL(redirect);
  url.searchParams.set("code", code);
  url.searchParams.set("state", state ?? authorize.searchParams.get("state") ?? "");
  url.searchParams.set("iss", iss ?? issuer);
  return url.toString();
}

async function signedCredential(fake: Issuer): Promise<ConnectorCredential> {
  const signed = await signIn(fake, { clientId: "preset-client" });
  if (!signed.ok) throw new Error("sign-in failed");
  return signed.credential;
}

type Issuer = {
  readonly origin: string;
  readonly counts: { register: number; token: number };
  readonly close: () => Promise<void>;
};

function startIssuer(options: {
  readonly registration?: boolean;
  readonly registrationStatus?: number;
  readonly metadataDocument?: boolean;
  readonly s256?: boolean;
  readonly metadata?: boolean;
  readonly refreshError?: "invalid_grant" | "invalid_client";
  readonly refuseDocumentToken?: boolean;
  readonly granted?: readonly string[];
  readonly email?: string;
}): Promise<Issuer> {
  const counts = { register: 0, token: 0 };
  const originHolder: { origin: string } = { origin: "" };
  const server = createServer((request, response) => {
    void route(request, response, counts, options, originHolder).catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      originHolder.origin = `http://127.0.0.1:${String(address.port)}`;
      resolve({
        origin: originHolder.origin,
        counts,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              done();
            });
            server.closeAllConnections();
          }),
      });
    });
  });
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  counts: { register: number; token: number },
  options: {
    readonly registration?: boolean;
    readonly registrationStatus?: number;
    readonly metadataDocument?: boolean;
    readonly s256?: boolean;
    readonly metadata?: boolean;
    readonly refreshError?: "invalid_grant" | "invalid_client";
    readonly refuseDocumentToken?: boolean;
    readonly granted?: readonly string[];
    readonly email?: string;
  },
  originHolder: { origin: string },
): Promise<void> {
  const origin = originHolder.origin;
  const url = new URL(request.url ?? "/", origin);
  if (options.metadata === false) {
    send(response, 404, { error: "not_found" });
    return;
  }
  if (request.method === "GET" && url.pathname.includes("oauth-protected-resource")) {
    send(response, 200, {
      resource: origin,
      authorization_servers: [origin],
      scopes_supported: ["read", "write"],
      bearer_methods_supported: ["header"],
    });
    return;
  }
  if (request.method === "GET" && url.pathname.includes("oauth-authorization-server")) {
    send(response, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: options.s256 === false ? ["plain"] : ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
      ...(options.registration === true ? { registration_endpoint: `${origin}/register` } : {}),
      ...(options.metadataDocument === true ? { client_id_metadata_document_supported: true } : {}),
    });
    return;
  }
  if (request.method === "POST" && url.pathname === "/register") {
    counts.register += 1;
    const body = JSON.parse(await readBody(request)) as { redirect_uris?: string[] };
    if (options.registrationStatus !== undefined) {
      send(response, options.registrationStatus, { error: "forbidden" });
      return;
    }
    send(response, 201, {
      client_id: "issued-client",
      redirect_uris: body.redirect_uris ?? [],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    return;
  }
  if (request.method === "POST" && url.pathname === "/token") {
    counts.token += 1;
    const params = new URLSearchParams(await readBody(request));
    if (options.refreshError !== undefined && params.get("grant_type") === "refresh_token") {
      send(response, 400, { error: options.refreshError });
      return;
    }
    if (options.refuseDocumentToken === true && (params.get("client_id") ?? "").startsWith("https://")) {
      send(response, 401, { error: "invalid_client" });
      return;
    }
    const refresh = params.get("grant_type") === "refresh_token";
    send(response, 200, {
      access_token: refresh ? "access-2" : "access-1",
      token_type: "Bearer",
      expires_in: 90,
      refresh_token: refresh ? "refresh-2" : "refresh-1",
      scope: (options.granted ?? ["read", "write"]).join(" "),
      ...(options.email === undefined ? {} : { email: options.email }),
    });
    return;
  }
  send(response, 404, { error: "not_found" });
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}
