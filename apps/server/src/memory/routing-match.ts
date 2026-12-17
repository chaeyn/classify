import { memberMentions, type TeamRosterMember } from "../conversations/teams.js";
import { informative } from "./rank.js";

const FOLLOW_UP_WORDS = new Set(
  [
    "go on continue keep going ok okay yes yeah yep no nope sure thanks thank do done did it that this these those",
    "now next then again try check look see start stop wait",
    "이어서 계속 다시 해 해줘 해줄래 해봐 하자 해라 했어 됐어 돼 되나 확인 확인해 확인해봐 확인해줘 그래 그럼 응 네 예 아니 아니야",
    "이거 그거 저거 이제 지금 다 끝 끝났어 시작 시작해 멈춰 ㄱㄱ ㅇㅋ ㅇㅇ ㄴㄴ",
  ]
    .join(" ")
    .split(" "),
);

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/;

export function stripped(text: string, roster: readonly TeamRosterMember[]): string {
  const lines = text.split("\n").filter((line) => !line.trimStart().startsWith(">"));
  const body = lines.join("\n");
  const mentions = memberMentions(body, roster);
  let out = body;
  for (let index = mentions.length - 1; index >= 0; index -= 1) {
    const mention = mentions[index];
    if (mention === undefined) continue;
    out = `${out.slice(0, mention.start)}${out.slice(mention.end)}`;
  }
  return out.replace(/\s+/g, " ").trim();
}

export function contentWords(text: string): string[] {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = tokens.filter((token) => !FOLLOW_UP_WORDS.has(token));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const word of informative(words)) {
    if (seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

export function routingTerms(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (term: string): void => {
    if (seen.has(term)) return;
    seen.add(term);
    out.push(term);
  };
  for (const word of contentWords(text)) {
    if (!CJK.test(word) || word.length <= 2) {
      add(word);
      continue;
    }
    for (let index = 0; index + 2 <= word.length; index += 1) add(word.slice(index, index + 2));
  }
  return out;
}

export function similarity(a: Iterable<string>, b: Iterable<string>): number {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const term of left) {
    if (right.has(term)) shared += 1;
  }
  return shared / (left.size + right.size - shared);
}

const RULE_COVERAGE = 0.6;
const RULE_POST_SHARE = 0.2;

export interface RuleMatchScore {
  readonly ratio: number;
  readonly shared: number;
}

export function ruleMatchScore(
  about: string,
  post: string,
  roster: readonly TeamRosterMember[],
): RuleMatchScore | null {
  const aboutTerms = routingTerms(about);
  if (aboutTerms.length === 0) return null;
  const postTerms = routingTerms(stripped(post, roster));
  if (postTerms.length === 0) return null;
  const postSet = new Set(postTerms);
  const shared = aboutTerms.filter((term) => postSet.has(term)).length;
  if (shared === 0) return null;
  const ratio = shared / aboutTerms.length;
  if (ratio < RULE_COVERAGE) return null;
  if (shared / postTerms.length < RULE_POST_SHARE) return null;
  const words = contentWords(about);
  const needed = words.length === 1 ? 1 : 2;
  let covered = 0;
  for (const word of words) {
    if (wordTerms(word).some((term) => postSet.has(term))) covered += 1;
  }
  if (covered < needed) return null;
  return { ratio, shared };
}

export function ruleMatches(about: string, post: string, roster: readonly TeamRosterMember[]): boolean {
  return ruleMatchScore(about, post, roster) !== null;
}

function wordTerms(word: string): string[] {
  if (!CJK.test(word) || word.length <= 2) return [word];
  const out: string[] = [];
  for (let index = 0; index + 2 <= word.length; index += 1) out.push(word.slice(index, index + 2));
  return out;
}

const ABOUT_CAP = 80;
const ABOUT_SPACE_MIN = 40;

export function aboutOf(text: string, roster: readonly TeamRosterMember[]): string {
  const clean = stripped(text, roster).replace(/"/g, "'");
  if (clean.length <= ABOUT_CAP) return clean;
  let end = ABOUT_CAP;
  if (end < clean.length && isHighSurrogate(clean.charCodeAt(end - 1)) && isLowSurrogate(clean.charCodeAt(end))) {
    end -= 1;
  }
  const space = clean.lastIndexOf(" ", end);
  if (space >= ABOUT_SPACE_MIN) end = space;
  return clean.slice(0, end).trimEnd();
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
