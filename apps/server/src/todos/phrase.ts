import { TODO_TEXT_MAX, TODO_TEXT_MIN } from "@chaeyn/classify-protocol";

export const TODO_ADD_PHRASE_PATTERNS: readonly RegExp[] = [
  /^add\s+(.+?)\s+to\s+my\s+todo\s+list[.!?]*$/iu,
  /^add\s+(.+?)\s+to\s+todos[.!?]*$/iu,
  /^put\s+(.+?)\s+to\s+todos[.!?]*$/iu,
  /^(?:\uD560\s?\uC77C(?:\s?\uBAA9\uB85D)?|\uD22C\uB450(?:\s?\uBAA9\uB85D)?)\uC5D0\s+(.+?)\s+(?:\uCD94\uAC00\uD574\s?\uC8FC\uC2ED\uC2DC\uC624|\uCD94\uAC00\uD574\s?\uC8FC\uC138\uC694|\uCD94\uAC00\uD574\s?\uC918|\uCD94\uAC00\uD574|\uCD94\uAC00)[.!?]*$/u,
];

export function matchTodoAddPhrase(message: string): string | null {
  const trimmed = message.trim();
  for (const pattern of TODO_ADD_PHRASE_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match === null) continue;
    const text = (match[1] ?? "").trim();
    if (text.length < TODO_TEXT_MIN || text.length > TODO_TEXT_MAX) return null;
    return text;
  }
  return null;
}
