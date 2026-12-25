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
const HANGUL_WORD = /[\uac00-\ud7a3]/;

const CONTINUATION_WORDS = new Set(
  [
    "also too again then else instead still continue same wait",
    "ok okay yes yeah sure thanks thank",
    "\uACC4\uC18D \uB2E4\uC2DC \uC774\uC5B4\uC11C \uADF8\uB7FC \uADF8\uB7EC\uBA74 \uADF8\uB798 \uADF8\uAC70 \uADF8\uAC83 \uADF8\uAC78 \uAC70\uAE30 \uAC70\uAE30\uC5D0 \uC774\uAC70 \uC774\uAC83 \uC774\uAC78 \uC800\uAC70 \uB610 \uB610\uD55C \uB354 \uD568\uAED8 \uAC19\uC774 \uBC29\uAE08 \uC544\uAE4C \uC751 \uB124 \uC608",
  ]
    .join(" ")
    .split(" "),
);

const CONTINUATION_PREFIXES = [...CONTINUATION_WORDS].filter((word) => word.length >= 2 && HANGUL_WORD.test(word));

export function followsUp(text: string): boolean {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.some(
    (token) =>
      CONTINUATION_WORDS.has(token) ||
      (HANGUL_WORD.test(token) && CONTINUATION_PREFIXES.some((word) => token.startsWith(word))),
  );
}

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
const KEYWORD = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;
const DATE_WORDS = new Set([
  "jan", "january", "feb", "february", "mar", "march", "apr", "april",
  "may", "jun", "june", "jul", "july", "aug", "august",
  "sep", "sept", "september", "oct", "october", "nov", "november", "dec", "december",
  "mon", "monday", "tue", "tues", "tuesday", "wed", "wednesday", "thu", "thur", "thurs", "thursday",
  "fri", "friday", "sat", "saturday", "sun", "sunday",
]);
const PATTERN_TERMS = 4;

export function patternKeywords(about: string): string[] | null {
  const parts = about.split(",").map((part) => part.trim().toLowerCase());
  if (parts.length < 2) return null;
  if (parts.some((part) => part.length === 0 || !KEYWORD.test(part))) return null;
  const unique = [...new Set(parts)];
  return unique.length >= 2 ? unique : null;
}

export function patternOf(text: string, roster: readonly TeamRosterMember[]): string | null {
  const withoutNames = maskNames(stripped(text, roster), roster);
  const terms = contentWords(withoutNames);
  const keywords: string[] = [];
  for (const term of terms) {
    if (keywords.length >= PATTERN_TERMS) break;
    if (/\d/.test(term) || DATE_WORDS.has(term)) continue;
    keywords.push(term);
  }
  if (keywords.length < 2) return null;
  while (keywords.length > 2 && keywords.join(", ").length > ABOUT_CAP) keywords.pop();
  const about = keywords.join(", ");
  return about.length <= ABOUT_CAP ? about : null;
}

function maskNames(text: string, roster: readonly TeamRosterMember[]): string {
  let out = text;
  for (const member of roster) {
    const name = member.name.trim();
    if (name.length === 0) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, "giu"), "$1");
  }
  return out;
}

function patternTerms(keywords: readonly string[]): Set<string> {
  return new Set(keywords.flatMap((keyword) => routingTerms(keyword)));
}

export function ruleSimilarity(left: string, right: string): number {
  const leftKeywords = patternKeywords(left);
  const rightKeywords = patternKeywords(right);
  if (leftKeywords !== null && rightKeywords !== null) {
    return similarity(patternTerms(leftKeywords), patternTerms(rightKeywords));
  }
  if (leftKeywords !== null) return patternCoverage(leftKeywords, right);
  if (rightKeywords !== null) return patternCoverage(rightKeywords, left);
  return similarity(routingTerms(left), routingTerms(right));
}

function patternCoverage(keywords: readonly string[], text: string): number {
  const wanted = patternTerms(keywords);
  if (wanted.size === 0) return 0;
  const have = new Set(routingTerms(text));
  if (have.size === 0) return 0;
  let shared = 0;
  for (const term of wanted) if (have.has(term)) shared += 1;
  return shared / wanted.size;
}

export function ruleMatchScore(
  about: string,
  post: string,
  roster: readonly TeamRosterMember[],
): { readonly ratio: number; readonly shared: number } | null {
  const keywords = patternKeywords(about);
  if (keywords !== null) return patternMatchScore(keywords, post, roster);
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

function patternMatchScore(
  keywords: readonly string[],
  post: string,
  roster: readonly TeamRosterMember[],
): { readonly ratio: number; readonly shared: number } | null {
  const postTerms = routingTerms(stripped(post, roster));
  if (postTerms.length === 0) return null;
  const postSet = new Set(postTerms);
  const needed = Math.max(2, Math.ceil(keywords.length / 2));
  let matched = 0;
  const covered = new Set<string>();
  for (const keyword of keywords) {
    const terms = routingTerms(keyword);
    if (terms.length === 0) continue;
    if (!terms.every((term) => postSet.has(term))) continue;
    matched += 1;
    for (const term of terms) covered.add(term);
  }
  if (matched < needed) return null;
  if (matched < keywords.length && covered.size / postTerms.length < RULE_POST_SHARE) return null;
  return { ratio: matched / keywords.length, shared: matched };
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
