import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/client";
import { handOff } from "./handoff.ts";
import { annotationCounts, callThroughClassify, listWith, MODERN_REVISION, toolSizes, type Listing } from "./mcp.ts";
import { discover, discoveryProblem, offeredPaths, signIn, type Browser, type ClientChoice, type ClientPath, type Discovery, type SignIn } from "./signin.ts";

export const CHECKS = [
  "discovery",
  "registration-typed",
  "registration-metadata-document",
  "registration-dynamic",
  "pkce",
  "state-and-iss",
  "redirect-loopback",
  "redirect-paste",
  "handoff-refresh",
  "protocol-current",
  "protocol-older",
  "tool-count",
  "annotations",
  "call",
] as const;

export type CheckName = (typeof CHECKS)[number];
export type Status = "pass" | "fail" | "skip";
export type CheckResult = { readonly check: CheckName; readonly status: Status; readonly detail: string };

export type Target = {
  readonly id: string;
  readonly title: string;
  readonly serverUrl: string;
  readonly typed?: { readonly clientId: string; readonly clientSecret?: string };
  readonly metadataUrl?: string;
  readonly readTool?: { readonly name: string; readonly arguments: Record<string, unknown> };
  readonly scope?: string;
};

export type Browsers = { readonly loopback?: Browser; readonly paste?: Browser };

export type Report = {
  readonly target: string;
  readonly sdk: { readonly modern: string; readonly legacy: readonly string[] };
  readonly results: readonly CheckResult[];
  readonly listing: Listing | null;
};

const REGISTRATIONS: readonly { check: CheckName; path: ClientPath }[] = [
  { check: "registration-typed", path: "typed" },
  { check: "registration-metadata-document", path: "metadata-document" },
  { check: "registration-dynamic", path: "dynamic" },
];

export async function runChecks(target: Target, browsers: Browsers, timeoutMs = 300_000): Promise<Report> {
  const results: CheckResult[] = [];
  const record = (check: CheckName, status: Status, detail: string): void => {
    results.push({ check, status, detail });
  };
  const attempt = async (check: CheckName, work: () => string | Promise<string>): Promise<void> => {
    try {
      record(check, "pass", await work());
    } catch (error) {
      record(check, "fail", messageOf(error));
    }
  };
  const sdk = { modern: MODERN_REVISION, legacy: [...SUPPORTED_PROTOCOL_VERSIONS] };
  const done = (listing: Listing | null): Report => ({ target: target.id, sdk, results: order(results), listing });

  let discovery: Discovery | null = null;
  await attempt("discovery", async () => {
    const found = await discover(target.serverUrl);
    const problem = discoveryProblem(found);
    if (problem !== null) throw new Error(problem);
    discovery = found;
    return discoveryDetail(found);
  });
  const found = discovery as Discovery | null;
  const first = browsers.loopback ?? browsers.paste;
  if (found === null || first === undefined) {
    const reason = found === null ? "discovery failed" : "no browser was given";
    for (const check of CHECKS) if (check !== "discovery") record(check, "skip", reason);
    return done(null);
  }

  const signed: SignIn[] = [];
  for (const entry of REGISTRATIONS) {
    const choice = choiceFor(entry.path, target, found);
    if (typeof choice === "string") {
      record(entry.check, "skip", choice);
      continue;
    }
    await attempt(entry.check, async () => {
      const result = await signIn({ discovery: found, client: choice, browser: first, timeoutMs, ...scoped(target) });
      signed.push(result);
      return registrationDetail(result);
    });
  }
  const signedIn = signed[0];
  if (signedIn === undefined) {
    for (const check of CHECKS.slice(4)) record(check, "skip", "no sign-in completed");
    return done(null);
  }

  await attempt("pkce", () => {
    const sent = new URL(signedIn.authorizationUrl).searchParams;
    if (sent.get("code_challenge_method") !== "S256" || sent.get("code_challenge") === null) {
      throw new Error("the authorization request carried no S256 challenge");
    }
    if (sent.get("resource") === null) throw new Error("the authorization request carried no resource parameter");
    return `S256 is listed; the challenge, resource ${String(sent.get("resource"))}, and the verifier were sent and the code was exchanged`;
  });

  await attempt("state-and-iss", () => {
    const advertised = found.metadata.authorization_response_iss_parameter_supported === true;
    if (signed.every((item) => item.issChecked)) return "state matched; iss came back and matched the issuer on every callback";
    if (advertised) throw new Error("the metadata advertises iss and a callback came back without it");
    return "state matched; the server neither advertises nor sends iss, which RFC 9207 allows";
  });

  const loopbackSignIn = signed.find((item) => !item.pasted);
  if (loopbackSignIn === undefined) record("redirect-loopback", "skip", "every sign-in used the pasted URL; run again without --paste");
  else {
    await attempt("redirect-loopback", () => {
      const ports = new Set(signed.filter((item) => !item.pasted).map((item) => new URL(item.redirectUri).port));
      const redirect = new URL(loopbackSignIn.redirectUri);
      if (redirect.hostname !== "127.0.0.1") throw new Error(`the redirect host is ${redirect.hostname}`);
      if (redirect.port === "") throw new Error("the redirect has no port");
      return `the browser came back to 127.0.0.1 on ${String(ports.size)} different port(s) at ${redirect.pathname}`;
    });
  }

  const pasteBrowser = browsers.paste;
  if (pasteBrowser === undefined) record("redirect-paste", "skip", "run again with --paste to sign in by pasting the redirect URL");
  else {
    await attempt("redirect-paste", async () => {
      const reuse = signedIn.path === "dynamic" ? reuseOf(signedIn) : choiceFor(signedIn.path, target, found);
      if (typeof reuse === "string") throw new Error(reuse);
      const again = signedIn.pasted ? signedIn : await signIn({ discovery: found, client: reuse, browser: pasteBrowser, timeoutMs, ...scoped(target) });
      if (!again.pasted) throw new Error("the sign-in did not read a pasted URL");
      const reused = signedIn.path === "dynamic" && !signedIn.pasted ? "; the registered client id was reused on a new port" : "";
      return `the printed URL was pasted back, its state and port checked, and the code exchanged${reused}`;
    });
  }

  let accessToken = signedIn.credential.accessToken;
  await attempt("handoff-refresh", async () => {
    const moved = await handOff(signedIn.credential);
    if (moved.pid === process.pid) throw new Error("the refresh ran in this process");
    if (moved.mode !== 0o600) throw new Error(`the credential file was mode ${moved.mode.toString(8)}`);
    if (!moved.newAccessToken) throw new Error("the refresh returned the same access token");
    const listed = await listWith(target.serverUrl, moved.credential.accessToken, "legacy");
    accessToken = moved.credential.accessToken;
    const rotation = moved.newRefreshToken ? "the refresh token rotated" : "the refresh token did not rotate";
    return `process ${String(moved.pid)} refreshed the moved credential; ${rotation}; the new access token listed ${String(listed.tools.length)} tools`;
  });

  let listing: Listing | null = null;
  await attempt("protocol-current", async () => {
    const modern = await listWith(target.serverUrl, accessToken, { pin: MODERN_REVISION });
    listing = modern;
    return `pinned ${MODERN_REVISION}: ${modern.server} answered with ${modern.protocolVersion}, ${modern.sessionId === null ? "no session id" : "a session id"}`;
  });
  await attempt("protocol-older", async () => {
    const legacy = await listWith(target.serverUrl, accessToken, "legacy");
    listing ??= legacy;
    return `initialize handshake: ${legacy.server} negotiated ${legacy.protocolVersion}, ${legacy.sessionId === null ? "no session id" : "a session id"}`;
  });

  const listed = listing as Listing | null;
  if (listed === null) {
    record("tool-count", "skip", "the tool list could not be read");
    record("annotations", "skip", "the tool list could not be read");
  } else {
    await attempt("tool-count", () => {
      const sizes = toolSizes(listed.tools);
      const largest = sizes.largest === null ? "none" : `${sizes.largest.name} at ${String(sizes.largest.bytes)} bytes`;
      return `${String(sizes.count)} tools; ${String(sizes.totalBytes)} bytes of definitions (${String(sizes.descriptionBytes)} of descriptions); largest ${largest}`;
    });
    await attempt("annotations", () => {
      const counts = annotationCounts(listed.tools);
      const hints = Object.entries(counts.hints).map(([key, count]) => `${key} ${String(count)}`);
      const other = counts.other.length === 0 ? "" : `; other keys ${counts.other.join(", ")}`;
      return `${hints.length === 0 ? "no hints" : hints.join(", ")}; ${String(counts.none)} of ${String(listed.tools.length)} tools carry none${other}`;
    });
  }

  const readTool = target.readTool;
  if (readTool === undefined) record("call", "skip", "this target names no read-only tool to call");
  else await attempt("call", () => callThroughClassify(target.serverUrl, accessToken, readTool.name, readTool.arguments));

  return done(listed);
}

export function formatReport(report: Report): string {
  const lines = [`target ${report.target}; SDK modern ${report.sdk.modern}, older ${report.sdk.legacy.join(", ")}`];
  for (const result of report.results) lines.push(`${result.status.padEnd(4)}  ${result.check.padEnd(30)}  ${result.detail}`);
  const failed = report.results.filter((result) => result.status === "fail").length;
  const passed = report.results.filter((result) => result.status === "pass").length;
  lines.push(`${String(passed)} pass, ${String(failed)} fail, ${String(report.results.length - passed - failed)} skip`);
  return lines.join("\n");
}

function choiceFor(path: ClientPath, target: Target, discovery: Discovery): ClientChoice | string {
  if (!offeredPaths(discovery).includes(path)) return `the metadata does not offer ${path === "dynamic" ? "dynamic registration" : "a client metadata document"}`;
  if (path === "typed") return target.typed === undefined ? "no client id was typed for this target" : { kind: "typed", ...target.typed };
  if (path === "metadata-document") {
    return target.metadataUrl === undefined ? "no client metadata document URL was given" : { kind: "metadata-document", url: target.metadataUrl };
  }
  return { kind: "dynamic" };
}

function reuseOf(result: SignIn): ClientChoice {
  return {
    kind: "dynamic",
    reuse: { clientId: result.clientId, ...(result.clientSecret === undefined ? {} : { clientSecret: result.clientSecret }) },
  };
}

function scoped(target: Target): { scope?: string } {
  return target.scope === undefined ? {} : { scope: target.scope };
}

function discoveryDetail(found: Discovery): string {
  const resource =
    found.resourceFrom === "none"
      ? "no RFC 9728 document"
      : `RFC 9728 document from the ${found.resourceFrom === "challenge" ? "401 challenge" : "well-known path"}`;
  const paths = offeredPaths(found).filter((path) => path !== "typed");
  return `${String(found.challengeStatus)} without a token; ${resource}; RFC 8414 issuer ${found.metadata.issuer}; offers ${paths.length === 0 ? "no registration" : paths.join(" and ")}`;
}

function registrationDetail(result: SignIn): string {
  if (result.path === "typed") return `the typed client id was used${result.clientSecret === undefined ? "" : " with its secret"}; no registration call`;
  if (result.path === "metadata-document") return "the document URL was the client id and the server fetched it";
  return "a client id was registered and returned";
}

function order(results: CheckResult[]): CheckResult[] {
  return [...results].sort((left, right) => CHECKS.indexOf(left.check) - CHECKS.indexOf(right.check));
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : "the check failed";
}
