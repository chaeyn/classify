import { TODO_TEXT_MAX, TODO_TEXT_MIN } from "@chaeyn/classify-protocol";

export const TODO_ADD_PHRASE_PATTERNS: readonly RegExp[] = [
  /^add\s+(.+?)\s+to\s+my\s+todo\s+list[.!?]*$/iu,
  /^add\s+(.+?)\s+to\s+todos[.!?]*$/iu,
  /^put\s+(.+?)\s+to\s+todos[.!?]*$/iu,
  /^(?:할\s?일(?:\s?목록)?|투두(?:\s?목록)?)에\s+(.+?)\s+(?:추가해\s?주십시오|추가해\s?주세요|추가해\s?줘|추가해|추가)[.!?]*$/u,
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
