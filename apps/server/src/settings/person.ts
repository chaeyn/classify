import type { DatabaseSync } from "node:sqlite";
import { parse, personName } from "@chaeyn/classify-protocol";
import { text } from "../db/rows.js";

const PERSON_NAME_KEY = "person.name";

export function personNameSetting(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(PERSON_NAME_KEY);
  if (row === undefined) return null;
  const parsed = parse(personName, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : null;
}

export function writePersonName(db: DatabaseSync, name: string | null): boolean {
  if (personNameSetting(db) === name) return false;
  if (name === null) {
    db.prepare("DELETE FROM settings WHERE key = ?").run(PERSON_NAME_KEY);
    return true;
  }
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(PERSON_NAME_KEY, JSON.stringify(name));
  return true;
}

export function personLine(name: string | null): string {
  return name === null ? "" : `The person you work for is called ${JSON.stringify(name)}. Address them by that name.`;
}
