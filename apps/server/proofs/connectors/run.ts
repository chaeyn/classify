import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { formatReport, runChecks, type Browsers, type Report, type Target } from "./checks.ts";
import { fakeBrowsers, startFakePair } from "./fake.ts";
import type { Browser } from "./signin.ts";
import { OPT_IN, REAL_TARGETS, type RealTarget } from "./targets.ts";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const flag = (name: string): boolean => args.includes(name);
const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value === undefined || value.length === 0 ? undefined : value;
};

async function main(): Promise<number> {
  const id = option("--target") ?? "fake";
  if (id === "fake") return print(await runFake());
  const real = REAL_TARGETS.find((item) => item.id === id);
  if (real === undefined) {
    process.stderr.write(`unknown target ${id}; choose fake or ${REAL_TARGETS.map((item) => item.id).join(", ")}\n`);
    return 2;
  }
  if (env(OPT_IN) !== "1") {
    process.stdout.write(`${notRun(real)}\n`);
    return 0;
  }
  const target = realTarget(real);
  if (typeof target === "string") {
    process.stderr.write(`${target}\n`);
    return 2;
  }
  return print(await runChecks(target, realBrowsers(flag("--paste"))));
}

async function runFake(): Promise<Report> {
  const pair = await startFakePair();
  try {
    return await runChecks(pair.target, fakeBrowsers(), 10_000);
  } finally {
    await pair.close();
  }
}

function print(report: Report): number {
  process.stdout.write(`${formatReport(report)}\n`);
  const dir = option("--save");
  if (dir !== undefined && report.listing !== null) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${report.target}-tools.json`), JSON.stringify(report.listing.tools, null, 2));
  }
  return report.results.some((result) => result.status === "fail") ? 1 : 0;
}

function notRun(real: RealTarget): string {
  return [`not run  ${real.id}: set ${OPT_IN}=1 to sign in to ${real.title}`, ...real.records.map((line) => `  records: ${line}`)].join("\n");
}

function realTarget(real: RealTarget): Target | string {
  const url = env("CLASSIFY_CONNECTOR_PROOF_URL") ?? real.url;
  if (url === null) return `${real.id} needs CLASSIFY_CONNECTOR_PROOF_URL, the server URL from the vendor's MCP page`;
  const clientId = env("CLASSIFY_CONNECTOR_PROOF_CLIENT_ID");
  const clientSecret = env("CLASSIFY_CONNECTOR_PROOF_CLIENT_SECRET");
  if (real.client === "typed-required" && clientId === undefined) return `${real.id} needs CLASSIFY_CONNECTOR_PROOF_CLIENT_ID (and _CLIENT_SECRET if one was issued)`;
  const metadataUrl = env("MARU_OAUTH_CLIENT_METADATA_URL");
  const tool = env("CLASSIFY_CONNECTOR_PROOF_TOOL");
  const toolArgs = env("CLASSIFY_CONNECTOR_PROOF_TOOL_ARGS");
  const scope = env("CLASSIFY_CONNECTOR_PROOF_SCOPE");
  return {
    id: real.id,
    title: real.title,
    serverUrl: url,
    ...(clientId === undefined ? {} : { typed: { clientId, ...(clientSecret === undefined ? {} : { clientSecret }) } }),
    ...(metadataUrl === undefined ? {} : { metadataUrl }),
    ...(tool === undefined ? {} : { readTool: { name: tool, arguments: JSON.parse(toolArgs ?? "{}") as Record<string, unknown> } }),
    ...(scope === undefined ? {} : { scope }),
  };
}

function realBrowsers(paste: boolean): Browsers {
  const browser: Browser = {
    loopback: !paste,
    open(authorizationUrl) {
      process.stderr.write(`Opening the browser. If it does not open, visit:\n${authorizationUrl}\n`);
      const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      spawn(command, [authorizationUrl], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
      return Promise.resolve();
    },
    async paste(authorizationUrl) {
      process.stderr.write(`Open this URL in a browser on any computer:\n${authorizationUrl}\n`);
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await rl.question("Paste the full URL the browser was sent to: ");
      } finally {
        rl.close();
      }
    },
  };
  return paste ? { paste: browser } : { loopback: browser };
}

process.exitCode = await main();
