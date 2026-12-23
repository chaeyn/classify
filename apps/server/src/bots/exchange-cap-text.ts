import type { Result } from "@chaeyn/classify-protocol";

export const EXCHANGE_CAP = 5;

export const EXCHANGE_CAP_REASON =
  "Not answered: this exchange reached 5 messages";

export function formatBotMessageResult(result: Result<"bot.message">): string {
  if (result.state === "refused") return `refused: ${result.reason ?? EXCHANGE_CAP_REASON}\n`;
  if (result.state === "started") return `started (turn ${result.turn ?? "none"})\n`;
  const behind = result.behind === undefined ? "" : `, behind ${result.behind}`;
  return `queued (position ${String(result.position ?? 1)}${behind})\n`;
}
