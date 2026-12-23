import type { DatabaseSync } from "node:sqlite";
import type { UsageLimit } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { CLAUDE_LIMIT_TEXT } from "../providers/agent/usage.js";
import { hasClaudeHome } from "./claude-homes.js";
import { clearAccountUsage } from "./usage.js";

const PLAN_WINDOW = "All models";
const FIVE_HOURS = 300;
const WEEK = 10_080;

export function defaultClaudeAccount(db: DatabaseSync): string | null {
  const rows = db.prepare("SELECT id FROM accounts WHERE provider = 'claude' AND kind = 'agent' ORDER BY id").all();
  const found = rows.map((row) => text(row, "id")).find((id) => !hasClaudeHome(id));
  return found ?? null;
}

export function releaseClaudeLimit(db: DatabaseSync, id: string, limits: readonly UsageLimit[], readSince: string, now: string): boolean {
  const plan = limits.filter((limit) => limit.name === PLAN_WINDOW);
  if (!plan.some((limit) => limit.window === FIVE_HOURS) || !plan.some((limit) => limit.window === WEEK)) return false;
  if (plan.some((limit) => limit.usedPercent >= 100)) return false;
  return withTransaction(db, () => {
    const row = db.prepare("SELECT provider, kind, status FROM accounts WHERE id = ?").get(id);
    if (row === undefined || text(row, "provider") !== "claude" || text(row, "kind") !== "agent") return false;
    if (text(row, "status") !== "usage-limit-reached") return false;
    const flaggedSince = db.prepare("SELECT 1 FROM events WHERE type = 'account' AND ref = ? AND created_at > ?").get(id, readSince);
    if (flaggedSince !== undefined) return false;
    db.prepare("UPDATE accounts SET status = 'signed-in', error = NULL, skip_until = NULL WHERE id = ?").run(id);
    if (!limits.some((limit) => limit.usedPercent >= 100)) {
      db.prepare("DELETE FROM entry_skips WHERE account_id = ? AND substr(error, 1, ?) = ?").run(id, CLAUDE_LIMIT_TEXT.length, CLAUDE_LIMIT_TEXT);
    }
    clearAccountUsage(db, id);
    appendEvent(db, { type: "account", ref: id, createdAt: now });
    return true;
  });
}
