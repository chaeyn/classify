import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { dataPaths } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { parseConnectorArgs, runConnector } from "./connector.js";
import { run, type RunOptions } from "./run.js";

const ACCESS = "access-canary-oauth-0123456789";
const REFRESH = "refresh-canary-oauth-0123456789";
const SECRET = "secret-canary-oauth-0123456789";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";

const running: RunningDaemon[] = [];
const issuers: Issuer[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const issuer of issuers.splice(0)) await issuer.close();
  removeTempHomes();
});

describe("oauth connector sign-in", () => {
  it("pastes a redirect, reuses the issued client, and keeps tokens out of the output", async () => {
    const issuer = await startIssuer({ registration: true });
    const { env, home, daemon } = await boot();
    const added = await run(
      ["connector", "add", "cloud", "--title", "Cloud", "--url", issuer.origin, "--auth", "oauth"],
      { env, home, platform: "linux" },
    );
    expect(added.exitCode).toBe(0);
    expect((await run(["unlock"], { env, home, platform: "linux", stdinText: PASSPHRASE })).exitCode).toBe(0);

    const prompts: string[] = [];
    const first = await run(["connector", "signin", "cloud", "--label", "work"], {
      ...pasteOptions(env, home, issuer),
      stderr: (line) => prompts.push(line),
    });
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toBe("signed in cloud/work\n");
    expect(first.stdout).not.toContain(ACCESS);
    expect(first.stdout).not.toContain(REFRESH);
    expect(first.stderr).not.toContain(ACCESS);
    expect(first.stderr).not.toContain(REFRESH);
    expect(prompts.join("")).toContain(`${issuer.origin}/authorize`);
    expect(prompts.join("")).toContain("classify: could not open a browser.");
    expect(issuer.counts.register).toBe(1);
    expect(issuer.counts.token).toBe(1);
    const seal = await daemon.secrets.get("connection/cloud-work");
    expect(seal).toContain(REFRESH);
    expect(seal).not.toContain(SECRET);

    let reused = "";
    const second = await run(["connector", "signin", "cloud", "--label", "work"], {
      ...pasteOptions(env, home, issuer),
      open: (url) => {
        reused = url;
        return false;
      },
      readPaste: () => callbackFor(reused, issuer.origin),
    });
    expect(second.exitCode).toBe(0);
    expect(second.stdout).not.toContain(ACCESS);
    expect(second.stderr).not.toContain(REFRESH);
    expect(reused).toContain("client_id=issued-client");
    expect(issuer.counts.register).toBe(1);
    expect(issuer.counts.token).toBe(2);
  });

  it("on a machine with no browser, prints the link before waiting and signs in from the pasted address", async () => {
    const issuer = await startIssuer({ registration: true });
    const { env, home } = await signedOut(issuer);
    for (const remote of [{ SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22", DISPLAY: ":0" }, {}]) {
      const prompts: string[] = [];
      let opened = 0;
      const signed = await run(["connector", "signin", "cloud", "--label", "work"], {
        env: { ...env, ...remote },
        home,
        platform: "linux",
        stderr: (line) => prompts.push(line),
        open: () => {
          opened += 1;
          return true;
        },
        readPaste: () => callbackFor(authorizeLink(prompts.join("")), issuer.origin),
        signInTimeoutMs: 5_000,
      });
      expect(signed).toMatchObject({ exitCode: 0, stdout: "signed in cloud/work\n" });
      expect(opened).toBe(0);
      const text = prompts.join("");
      expect(text).toContain("classify: this machine has no browser (an ssh session or no display)");
      expect(text).toContain("Copy the whole address from its address bar, paste it here");
      expect(text).toContain("Connect apps");
      expect(text).not.toContain(ACCESS);
    }
  });

  it("--paste skips the browser even where one would open", async () => {
    const issuer = await startIssuer({ registration: true });
    const { env, home } = await signedOut(issuer);
    const prompts: string[] = [];
    let opened = 0;
    const signed = await run(["connector", "signin", "cloud", "--label", "work", "--paste"], {
      env: { ...env, DISPLAY: ":0" },
      home,
      platform: "linux",
      stderr: (line) => prompts.push(line),
      open: () => {
        opened += 1;
        return true;
      },
      readPaste: () => callbackFor(authorizeLink(prompts.join("")), issuer.origin),
    });
    expect(signed.exitCode).toBe(0);
    expect(opened).toBe(0);
    expect(prompts.join("")).not.toContain("classify: ");
  });

  it("says why when the browser never comes back", async () => {
    const issuer = await startIssuer({ registration: true });
    const { env, home } = await signedOut(issuer);
    const signed = await run(["connector", "signin", "cloud", "--label", "work"], {
      env: { ...env, DISPLAY: ":0" },
      home,
      platform: "linux",
      open: () => true,
      signInTimeoutMs: 200,
    });
    expect(signed.exitCode).toBe(1);
    expect(signed.stderr).toContain(
      "classify: the sign-in callback timed out: the browser never came back to http://127.0.0.1 on this machine.",
    );
    expect(signed.stderr).toContain("A browser on another computer cannot reach it. Run again with --paste");
  });

  it("says when the authorization server refuses dynamic registration", async () => {
    const issuer = await startIssuer({ registration: true, registrationStatus: 403 });
    const { env, home } = await signedOut(issuer);
    const refused = await run(["connector", "signin", "cloud", "--label", "work"], {
      env,
      home,
      platform: "linux",
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toBe(
      "classify: the server only allows approved apps to sign in this way; use another connector or a client id of your own app\n",
    );
    expect(refused.stdout).toBe("");
    expect(issuer.counts.register).toBe(1);
    expect(issuer.counts.token).toBe(0);
  });

  it("asks for a client id, and reads a client secret from stdin", async () => {
    const issuer = await startIssuer({});
    const { env, home, dataDir, daemon } = await boot();
    expect(
      (
        await run(["connector", "add", "cloud", "--title", "Cloud", "--url", issuer.origin, "--auth", "oauth"], {
          env,
          home,
          platform: "linux",
        })
      ).exitCode,
    ).toBe(0);
    const missing = await run(["connector", "signin", "cloud", "--label", "work"], { env, home, platform: "linux" });
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toBe("classify: a client id is required\n");
    expect(missing.stdout).toBe("");
    expect(issuer.counts.token).toBe(0);

    expect((await run(["unlock"], { env, home, platform: "linux", stdinText: PASSPHRASE })).exitCode).toBe(0);
    const options = {
      env: { ...env, DISPLAY: ":0" },
      home,
      platform: "linux" as const,
      stderr: () => undefined,
      stdinText: `${SECRET}\npending`,
      open: (url: string) => {
        options.stdinText = callbackFor(url, issuer.origin);
        return false;
      },
    };
    const signed = await runConnector(
      parseConnectorArgs(["signin", "cloud", "--label", "work", "--client-id", "preset-client"]),
      dataPaths(dataDir).socketPath,
      options,
    );
    expect(signed.exitCode).toBe(0);
    expect(signed.stdout).toBe("signed in cloud/work\n");
    expect(signed.stdout).not.toContain(SECRET);
    expect(signed.stdout).not.toContain(ACCESS);
    expect(signed.stdout).not.toContain(REFRESH);
    expect(signed.stderr).not.toContain(SECRET);
    expect(signed.stderr).not.toContain(ACCESS);
    expect(signed.stderr).not.toContain(REFRESH);
    const seal = await daemon.secrets.get("connection/cloud-work");
    expect(seal).toContain(SECRET);
    expect(seal).toContain(REFRESH);
    expect(issuer.counts.register).toBe(0);
  });

  it("signs in to GitHub with the device flow when a client id is configured", async () => {
    const { env, home, daemon } = await boot();
    const add = ["connector", "add", "github", "--title", "GitHub", "--url", "https://mcp.example.com/", "--auth", "key"];
    expect((await run([...add, "--field", "token:header:Authorization:secret"], { env, home, platform: "linux" })).exitCode).toBe(0);
    expect((await run(["unlock"], { env, home, platform: "linux", stdinText: PASSPHRASE })).exitCode).toBe(0);
    const requests: string[] = [];
    const opened: string[] = [];
    const lines: string[] = [];
    const signed = await run(["connector", "signin", "github", "--label", "work"], {
      env: { ...env, MARU_GITHUB_CLIENT_ID: "Iv1.synthetic" },
      home,
      platform: "linux",
      stderr: (line) => {
        lines.push(line);
      },
      open: (url) => {
        opened.push(url);
        return true;
      },
      fetch: (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requests.push(url);
        if (url === "https://github.com/login/device/code") {
          return Promise.resolve(
            Response.json({ device_code: "device-1", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 0 }),
          );
        }
        return Promise.resolve(Response.json({ access_token: ACCESS, token_type: "bearer", scope: "repo" }));
      },
    });
    expect(signed.exitCode).toBe(0);
    expect(signed.stdout).toBe("signed in github/work\n");
    expect(signed.stdout + signed.stderr + lines.join("")).not.toContain(ACCESS);
    expect(lines.join("")).toContain("ABCD-1234");
    expect(opened).toEqual(["https://github.com/login/device"]);
    expect(requests).toEqual(["https://github.com/login/device/code", "https://github.com/login/oauth/access_token"]);
    expect(await daemon.secrets.get("connection/github-work")).toContain(`Bearer ${ACCESS}`);
  });

  it("keeps the GitHub token form when no client id is configured", async () => {
    const { env, home, daemon } = await boot();
    const add = ["connector", "add", "github", "--title", "GitHub", "--url", "https://mcp.example.com/", "--auth", "key"];
    expect((await run([...add, "--field", "token:header:Authorization:secret"], { env, home, platform: "linux" })).exitCode).toBe(0);
    expect((await run(["unlock"], { env, home, platform: "linux", stdinText: PASSPHRASE })).exitCode).toBe(0);
    let calls = 0;
    const signed = await run(["connector", "signin", "github", "--label", "work"], {
      env,
      home,
      platform: "linux",
      stdinText: `Bearer ${SECRET}`,
      fetch: () => {
        calls += 1;
        return Promise.reject(new Error("fetched"));
      },
    });
    expect(signed.exitCode).toBe(0);
    expect(calls).toBe(0);
    expect(await daemon.secrets.get("connection/github-work")).toContain(SECRET);
  });

  it("refuses an oauth connector with no remote url before any request", async () => {
    const { env, home } = await boot();
    let calls = 0;
    expect(
      (
        await run(
          ["connector", "add", "localbin", "--title", "Local", "--command", "notes-bin", "--auth", "oauth"],
          { env, home, platform: "linux" },
        )
      ).exitCode,
    ).toBe(0);
    const signed = await run(["connector", "signin", "localbin", "--label", "work"], {
      env,
      home,
      platform: "linux",
      fetch: () => {
        calls += 1;
        return Promise.reject(new Error("fetched"));
      },
    });
    expect(signed.exitCode).toBe(1);
    expect(signed.stderr).toBe("classify: an oauth connector needs a remote url\n");
    expect(calls).toBe(0);
  });
});

async function boot(): Promise<{
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly dataDir: string;
  readonly daemon: RunningDaemon;
}> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    mcp: unavailableMcpClient,
    stderr: () => undefined,
  });
  running.push(daemon);
  return { env: { MARU_HOME: dataDir }, home, dataDir, daemon };
}

async function signedOut(issuer: Issuer): Promise<{ readonly env: NodeJS.ProcessEnv; readonly home: string }> {
  const { env, home } = await boot();
  const added = await run(
    ["connector", "add", "cloud", "--title", "Cloud", "--url", issuer.origin, "--auth", "oauth"],
    { env, home, platform: "linux" },
  );
  expect(added.exitCode).toBe(0);
  expect((await run(["unlock"], { env, home, platform: "linux", stdinText: PASSPHRASE })).exitCode).toBe(0);
  return { env, home };
}

function authorizeLink(prompt: string): string {
  const link = prompt.split("\n").find((line) => line.includes("/authorize?"));
  if (link === undefined) throw new Error("the link was not printed before the paste was read");
  return link;
}

function pasteOptions(env: NodeJS.ProcessEnv, home: string, issuer: Issuer): RunOptions {
  let authorize = "";
  return {
    env: { ...env, DISPLAY: ":0" },
    home,
    platform: "linux",
    open: (url) => {
      authorize = url;
      return false;
    },
    readPaste: () => callbackFor(authorize, issuer.origin),
    stderr: () => undefined,
  };
}

function callbackFor(authorizeUrl: string, issuer: string): string {
  const authorize = new URL(authorizeUrl);
  const redirect = authorize.searchParams.get("redirect_uri");
  if (redirect === null) throw new Error("missing redirect");
  const url = new URL(redirect);
  url.searchParams.set("code", "test-code");
  url.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  url.searchParams.set("iss", issuer);
  return url.toString();
}

type Issuer = {
  readonly origin: string;
  readonly counts: { register: number; token: number };
  readonly close: () => Promise<void>;
};

function startIssuer(options: { readonly registration?: boolean; readonly registrationStatus?: number }): Promise<Issuer> {
  const counts = { register: 0, token: 0 };
  const originHolder = { origin: "" };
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
      const issuer: Issuer = {
        origin: originHolder.origin,
        counts,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              done();
            });
            server.closeAllConnections();
          }),
      };
      issuers.push(issuer);
      resolve(issuer);
    });
  });
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  counts: { register: number; token: number },
  options: { readonly registration?: boolean; readonly registrationStatus?: number },
  originHolder: { origin: string },
): Promise<void> {
  const origin = originHolder.origin;
  const url = new URL(request.url ?? "/", origin);
  if (request.method === "GET" && url.pathname.includes("oauth-protected-resource")) {
    send(response, 200, { resource: origin, authorization_servers: [origin] });
    return;
  }
  if (request.method === "GET" && url.pathname.includes("oauth-authorization-server")) {
    send(response, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
      ...(options.registration === true ? { registration_endpoint: `${origin}/register` } : {}),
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
    send(response, 200, {
      access_token: ACCESS,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: REFRESH,
      scope: "read write",
    });
    return;
  }
  send(response, 404, { error: "not_found" });
}

function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}
