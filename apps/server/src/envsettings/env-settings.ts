import type { DatabaseSync } from "node:sqlite";
import { ENV_SETTING_NAME_PATTERN } from "@chaeyn/maru-protocol";
import { lockedError, rethrowSeal } from "../accounts/accounts.js";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";

const RESERVED = new Set(["PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "TERM", "TMPDIR", "NODE_OPTIONS", "IFS", "ENV", "BASH_ENV"]);
const RESERVED_PREFIXES = ["MARU_", "LD_", "DYLD_", "TMUX"];

function secretIdOf(name: string): string {
  return `env:${name}`;
}

export function assertEnvSettingName(name: string): void {
  if (!ENV_SETTING_NAME_PATTERN.test(name)) {
    throw new MethodError("invalid_params", `${name} is not an environment variable name; use upper-case letters, digits, and _`);
  }
  if (RESERVED.has(name) || RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    throw new MethodError("invalid_params", `${name} is reserved and cannot be a setting`);
  }
}

export async function putEnvSetting(
  db: DatabaseSync,
  secrets: SecretStore,
  name: string,
  botId: string,
  value: string,
  now: string,
): Promise<void> {
  assertEnvSettingName(name);
  if (secrets.locked()) throw lockedError(secrets);
  try {
    await secrets.put(secretIdOf(name), value);
  } catch (error) {
    rethrowSeal(error);
  }
  db.prepare(
    "INSERT INTO env_settings (name, bot_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET bot_id = excluded.bot_id, updated_at = excluded.updated_at",
  ).run(name, botId, now);
}

function envSettingOwner(db: DatabaseSync, name: string): string | null {
  const row = db.prepare("SELECT bot_id FROM env_settings WHERE name = ?").get(name);
  return row === undefined ? null : text(row, "bot_id");
}

export function listEnvSettings(db: DatabaseSync, botId: string): { envs: { name: string; updatedAt: string }[] } {
  const rows = db.prepare("SELECT name, updated_at FROM env_settings WHERE bot_id = ? ORDER BY name ASC").all(botId);
  return { envs: rows.map((row) => ({ name: text(row, "name"), updatedAt: text(row, "updated_at") })) };
}

export function assertLendable(db: DatabaseSync, names: readonly string[], asker: { readonly botId: string } | null): void {
  for (const name of names) {
    const owner = envSettingOwner(db, name);
    if (owner === null) throw new MethodError("not_found", `no env setting ${name}; ask for it with maru ask --secret --to env:${name}`);
    if (asker !== null && asker.botId !== owner) {
      throw new MethodError("forbidden", `the env setting ${name} belongs to another bot`);
    }
  }
}

export async function readLent(
  db: DatabaseSync,
  secrets: SecretStore,
  names: readonly string[],
): Promise<Record<string, string>> {
  const lent: Record<string, string> = {};
  if (names.length === 0) return lent;
  if (secrets.locked()) throw lockedError(secrets);
  for (const name of names) {
    if (envSettingOwner(db, name) === null) throw new MethodError("not_found", `the env setting ${name} was removed`);
    let value: string | null;
    try {
      value = await secrets.get(secretIdOf(name));
    } catch (error) {
      rethrowSeal(error);
    }
    if (value === null) throw new MethodError("not_found", `the env setting ${name} has no value`);
    lent[name] = value;
  }
  return lent;
}

export function lentNamesOf(db: DatabaseSync, workerId: string): string[] {
  const row = db.prepare("SELECT env FROM workers WHERE id = ?").get(workerId);
  const raw = row === undefined ? null : textOrNull(row, "env");
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
}
