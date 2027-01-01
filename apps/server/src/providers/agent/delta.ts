import { createHash } from "node:crypto";
import type { ModelContent } from "../types.js";

export function deltaFrom(sent: readonly string[], messages: readonly ModelContent[]): number | null {
  if (sent.length === 0 || sent.length > messages.length) return null;
  for (let index = 0; index < sent.length; index += 1) {
    const message = messages[index];
    if (message === undefined || messagePrint(message) !== sent[index]) return null;
  }
  let from = sent.length;
  while (from < messages.length && messages[from]?.role !== "user") from += 1;
  return from < messages.length ? from : null;
}

export type HistoryChange = {
  readonly changedAt: number;
  readonly of: number;
  readonly role: string;
};

export function firstDifference(sent: readonly string[], messages: readonly ModelContent[]): HistoryChange {
  const count = Math.min(sent.length, messages.length);
  for (let index = 0; index < count; index += 1) {
    const message = messages[index];
    if (message === undefined || messagePrint(message) !== sent[index]) {
      return { changedAt: index, of: sent.length, role: message?.role ?? "none" };
    }
  }
  if (messages.length < sent.length) return { changedAt: messages.length, of: sent.length, role: "none" };
  return { changedAt: messages.length, of: sent.length, role: "none" };
}

export function messagePrint(message: ModelContent): string {
  return digest(JSON.stringify(message.role === "user" && message.turnStart ? { ...message, turnStart: undefined } : message));
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
