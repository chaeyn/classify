import type { ToolEffect } from "@chaeyn/classify-protocol";

const SEND_WORDS: ReadonlySet<string> = new Set(["send", "post", "reply"]);
const OUTBOUND_WORDS: ReadonlySet<string> = new Set(["publish", "share", "invite"]);
const IRREVERSIBLE_WORDS: ReadonlySet<string> = new Set([
  "publish",
  "share",
  "delete",
  "remove",
  "archive",
  "pay",
  "merge",
]);

export interface EffectSource {
  readonly name: string;
  readonly userEffect: ToolEffect | null;
  readonly pluginEffect: ToolEffect | null;
  readonly trustReadOnly: boolean;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
}

export function isPublishShareInvite(name: string): boolean {
  return OUTBOUND_WORDS.has(firstWord(name));
}

export function effectFor(source: EffectSource): ToolEffect {
  if (source.userEffect !== null) return source.userEffect;
  if (source.pluginEffect !== null) return source.pluginEffect;
  const word = firstWord(source.name);
  if (SEND_WORDS.has(word)) return "send";
  if (OUTBOUND_WORDS.has(word) || IRREVERSIBLE_WORDS.has(word)) return "irreversible";
  if (source.destructiveHint) return "irreversible";
  if (source.readOnlyHint && source.trustReadOnly) return "read";
  return "write";
}

export function ruleEffect(
  rules: readonly { readonly name: string; readonly effect: ToolEffect }[],
  name: string,
): ToolEffect | null {
  const rule = rules.find((item) => item.name === name);
  return rule === undefined ? null : rule.effect;
}

function firstWord(name: string): string {
  const split = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2");
  const match = /^[A-Za-z]+/u.exec(split);
  return match === null ? "" : match[0].toLowerCase();
}
