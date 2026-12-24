import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKS, formatReport, runChecks, type Browsers, type CheckName, type Report } from "./checks.ts";
import { fakeBrowsers, startFakePair, type FakePair } from "./fake.ts";
import { REAL_TARGETS } from "./targets.ts";

const pairs: FakePair[] = [];

afterEach(async () => {
  for (const pair of pairs.splice(0)) await pair.close();
});

async function fake(options: Parameters<typeof startFakePair>[0] = {}): Promise<FakePair> {
  const pair = await startFakePair(options);
  pairs.push(pair);
  return pair;
}

function status(report: Report, check: CheckName): string {
  return report.results.find((result) => result.check === check)?.status ?? "missing";
}

function detail(report: Report, check: CheckName): string {
  return report.results.find((result) => result.check === check)?.detail ?? "";
}

describe("connector proof against the recorded fake", () => {
  it("passes every check and reports one line per check", async () => {
    const pair = await fake();
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(report.results.map((result) => result.check)).toEqual([...CHECKS]);
    expect(report.results.filter((result) => result.status !== "pass")).toEqual([]);
    expect(pair.auth.registrations).toBe(1);
    expect(pair.auth.metadataDocumentFetches).toBe(1);
    expect(pair.auth.authorizeRequests.every((item) => item.codeChallengeMethod === "S256" && item.hasCodeChallenge && item.hasState)).toBe(true);
    expect(pair.auth.authorizeRequests.every((item) => item.resource === pair.mcp.url)).toBe(true);
    const codes = pair.auth.tokenRequests.filter((item) => item.grantType === "authorization_code");
    expect(codes).toHaveLength(4);
    expect(codes.every((item) => item.hasCodeVerifier && item.resource === pair.mcp.url)).toBe(true);
    expect(codes[0]?.hasClientSecret).toBe(true);
    expect(pair.auth.tokenRequests.filter((item) => item.grantType === "refresh_token")).toHaveLength(1);
    expect(new Set(pair.mcp.eras)).toEqual(new Set(["modern", "legacy"]));
    expect(pair.mcp.calls).toEqual(["get_page"]);
    expect(detail(report, "tool-count")).toMatch(/^6 tools; \d+ bytes/);
    expect(detail(report, "annotations")).toContain("1 of 6 tools carry none");
    const printed = formatReport(report);
    expect(printed).not.toMatch(/synthetic-(access|refresh|code)-/);
    expect(printed).toContain("14 pass, 0 fail, 0 skip");
  });

  it("finds the resource metadata on the well-known path when the challenge names none", async () => {
    const pair = await fake({ challengeWithoutMetadata: true });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "discovery")).toBe("pass");
    expect(detail(report, "discovery")).toContain("well-known path");
  });

  it("refuses a server whose metadata lists no PKCE methods", async () => {
    const pair = await fake({ faults: { omitPkceMethods: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "discovery")).toBe("fail");
    expect(detail(report, "discovery")).toContain("code_challenge_methods_supported");
    expect(report.results.filter((result) => result.status === "skip")).toHaveLength(CHECKS.length - 1);
    expect(pair.auth.authorizeRequests).toEqual([]);
  });

  it("refuses an issuer that is not the authorization server", async () => {
    const pair = await fake({ faults: { issuerMismatch: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "discovery")).toBe("fail");
    expect(pair.auth.tokenRequests).toEqual([]);
  });

  it("refuses a callback without iss when the server advertises it", async () => {
    const pair = await fake({ faults: { dropIss: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    for (const check of ["registration-typed", "registration-metadata-document", "registration-dynamic"] as const) {
      expect(status(report, check)).toBe("fail");
    }
    expect(pair.auth.tokenRequests).toEqual([]);
  });

  it("accepts a server that neither advertises nor sends iss", async () => {
    const pair = await fake({ faults: { omitIss: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "state-and-iss")).toBe("pass");
    expect(detail(report, "state-and-iss")).toContain("neither advertises nor sends iss");
  });

  it("refuses a callback whose state was changed", async () => {
    const pair = await fake();
    const honest = fakeBrowsers();
    const tampered: Browsers = {
      paste: {
        loopback: false,
        async paste(url) {
          const location = new URL(await (honest.paste?.paste(url) ?? Promise.resolve("")));
          location.searchParams.set("state", "synthetic-other-state");
          return location.toString();
        },
        open: () => Promise.resolve(),
      },
    };
    const report = await runChecks(pair.target, tampered, 5000);
    expect(status(report, "registration-typed")).toBe("fail");
    expect(detail(report, "registration-typed")).toBe("the state does not match");
    expect(pair.auth.tokenRequests).toEqual([]);
  });

  it("shows a reused registered client failing on a new port when the server wants the exact port", async () => {
    const pair = await fake({ registration: "dynamic", faults: { exactRedirectPort: true } });
    const target = { id: "fake", title: "strict", serverUrl: pair.target.serverUrl };
    const report = await runChecks(target, fakeBrowsers(), 5000);
    expect(status(report, "registration-typed")).toBe("skip");
    expect(status(report, "registration-metadata-document")).toBe("skip");
    expect(status(report, "registration-dynamic")).toBe("pass");
    expect(status(report, "redirect-paste")).toBe("fail");
    expect(detail(report, "redirect-paste")).toContain("redirect_uri is not registered");
  });

  it("fails the hand-off when no refresh token was issued", async () => {
    const pair = await fake({ faults: { noRefreshToken: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "handoff-refresh")).toBe("fail");
    expect(detail(report, "handoff-refresh")).toContain("no refresh token");
    expect(status(report, "protocol-current")).toBe("pass");
  });

  it("reports a refresh token that did not rotate", async () => {
    const pair = await fake({ faults: { keepRefreshToken: true } });
    const report = await runChecks(pair.target, fakeBrowsers(), 5000);
    expect(status(report, "handoff-refresh")).toBe("pass");
    expect(detail(report, "handoff-refresh")).toContain("did not rotate");
  });
});

describe("connector proof fixtures and script", () => {
  it("commits fixtures with no real ids or tokens", () => {
    const dir = new URL("./fixtures/", import.meta.url);
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(new URL(file, dir), "utf8");
      expect(text, file).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
      expect(text, file).not.toMatch(/\b(xox[abpr]-|ya29\.|ghp_|gho_|figd_|sk-|eyJ)[A-Za-z0-9_-]*/);
      expect(text, file).not.toMatch(/(?=[\w-]*\d)(?=[\w-]*[A-Z])[\w-]{24,}/);
      for (const host of text.match(/https?:\/\/[^/"\s{}]+/g) ?? []) {
        expect(["https://example.com", "http://127.0.0.1", "http://localhost"], `${file}: ${host}`).toContain(host);
      }
    }
  });

  it("prints not run for every real service without the opt-in variable", async () => {
    const script = fileURLToPath(new URL("./run.ts", import.meta.url));
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CLASSIFY_CONNECTOR_PROOF;
    for (const target of REAL_TARGETS) {
      const output = await new Promise<string>((resolve, reject) => {
        execFile(process.execPath, [script, "--target", target.id], { env, timeout: 20_000 }, (error, stdout) => {
          if (error === null) resolve(stdout);
          else reject(new Error(error.message));
        });
      });
      expect(output.startsWith(`not run  ${target.id}:`)).toBe(true);
      expect(output).toContain("records:");
    }
  });
});
