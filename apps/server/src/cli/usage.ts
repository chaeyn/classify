import { tokenUsageCsv, usagePeriodStart, type Result, type UsageLimit } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { DEVICE_OFFLINE } from "../usage/place.js";
import { READ_TIMEOUT_MS } from "../usage/read.js";
import { callMethod } from "./client.js";

export const USAGE_CALL_TIMEOUT_MS = READ_TIMEOUT_MS + 15_000;
const USAGE_POLL_MS = 1_000;

export const USAGE_COMMAND_USAGE =
  "  usage [--refresh]                    print each agent's plan usage, one line per device or account\n" +
  "  usage tokens [--days <n>]            print the tokens of every model call since the start of the day n-1 days ago as CSV\n";

const TOKEN_DAYS_MAX = 366;

export type UsageCommand =
  | { readonly command: "usage"; readonly refresh: boolean }
  | { readonly command: "usage-tokens"; readonly days: number };

export function parseUsageCommand(argv: readonly string[]): UsageCommand {
  if (argv.length === 0) return { command: "usage", refresh: false };
  if (argv.length === 1 && argv[0] === "--refresh") return { command: "usage", refresh: true };
  if (argv[0] === "tokens") return parseTokensCommand(argv.slice(1));
  throw new UsageError("usage: classify usage [--refresh] | classify usage tokens [--days <n>]");
}

function parseTokensCommand(argv: readonly string[]): UsageCommand {
  if (argv.length === 0) return { command: "usage-tokens", days: 1 };
  const days = argv.length === 2 && argv[0] === "--days" && /^\d+$/.test(argv[1] ?? "") ? Number(argv[1]) : 0;
  if (days < 1 || days > TOKEN_DAYS_MAX) throw new UsageError(`usage: classify usage tokens [--days <1-${String(TOKEN_DAYS_MAX)}>]`);
  return { command: "usage-tokens", days };
}

export async function runTokenUsage(days: number, socketPath: string, env?: NodeJS.ProcessEnv, now = new Date()): Promise<string> {
  const since = usagePeriodStart(now, days).toISOString();
  return tokenUsageCsv(await callMethod(socketPath, "usage.tokens", { since }, undefined, env));
}

export async function runUsage(
  refresh: boolean,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<string> {
  let result = await callMethod(socketPath, "usage.list", refresh ? { refresh: true } : {}, USAGE_CALL_TIMEOUT_MS, env);
  if (!refresh) return formatUsage(result);
  for (let waited = 0; waited < USAGE_CALL_TIMEOUT_MS && result.agents.some((agent) => agent.refreshing === true); waited += USAGE_POLL_MS) {
    await wait(USAGE_POLL_MS);
    result = await callMethod(socketPath, "usage.list", {}, USAGE_CALL_TIMEOUT_MS, env);
  }
  return formatUsage(result);
}

export function formatUsage(result: Result<"usage.list">): string {
  const lines = result.agents.map((agent) => {
    const head = [agent.agent, (agent.devices ?? [agent.device]).join(", "), agent.plan, agent.account ?? null]
      .filter((part): part is string => part !== null)
      .join("  ");
    const body =
      agent.unknown !== null || agent.limits.length === 0
        ? `unknown  ${agent.unknown ?? "No usage reported"}`
        : agent.limits.map(limitPhrase).join("; ");
    const away = agent.offline === true && agent.unknown !== DEVICE_OFFLINE ? `  (device offline, read ${agent.checkedAt})` : "";
    const busy = agent.refreshing === true ? "  (refreshing)" : "";
    return `${head}  ${body}${away}${busy}`;
  });
  return `${lines.join("\n")}\nchecked ${result.checkedAt}\n`;
}

function limitPhrase(limit: UsageLimit): string {
  const window = limit.window === null ? "" : `  ${windowPhrase(limit.window)}`;
  const reset = limit.resetsAt === null ? "" : `  resets ${limit.resetsAt}`;
  return `${limit.name}${window}  ${String(Math.round(limit.usedPercent))}%${reset}`;
}

function windowPhrase(minutes: number): string {
  if (minutes % 10_080 === 0) return minutes === 10_080 ? "weekly" : `${String(minutes / 10_080)}-week`;
  if (minutes % 1_440 === 0) return minutes === 1_440 ? "daily" : `${String(minutes / 1_440)}-day`;
  if (minutes % 60 === 0) return `${String(minutes / 60)}-hour`;
  return `${String(minutes)}-minute`;
}
