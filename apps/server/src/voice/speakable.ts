export const SENTENCE_MAX = 200;

const FENCE = /^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*|$)/gm;
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
const ADDRESS = /<?\b(?:https?|ftp):\/\/[^\s>)]+>?/g;
const LINE_MARK = /^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;
const INLINE_MARK = /[*_~`]+/g;
const SENTENCE_END = /(?<=[.!?。！？…])\s+/u;
const STREAM_END = /(?<=[.!?。！？…])\s+|\n+/gu;
const SPEAKABLE = /[\p{L}\p{N}]/u;

export function splitSpeakableStream(buffer: string): { readonly sentences: readonly string[]; readonly rest: string } {
  let cut = 0;
  STREAM_END.lastIndex = 0;
  for (const match of buffer.matchAll(STREAM_END)) {
    if (match[0].length === 0) continue;
    cut = Math.max(cut, match.index + match[0].length);
  }
  if (cut === 0) return { sentences: [], rest: buffer };
  return { sentences: speakableSentences(buffer.slice(0, cut)), rest: buffer.slice(cut) };
}

export function speakableSentences(markdown: string): string[] {
  const text = markdown.replace(/\r\n?/g, "\n").replace(FENCE, "\n").replace(IMAGE, " ").replace(LINK, "$1").replace(ADDRESS, " ");
  return text
    .split("\n")
    .filter((line) => !RULE.test(line))
    .map((line) => line.replace(LINE_MARK, "").replace(INLINE_MARK, "").replaceAll("|", " ").replace(/\s+/g, " ").trim())
    .flatMap((line) => line.split(SENTENCE_END))
    .flatMap((sentence) => bounded(sentence.trim()))
    .filter((sentence) => SPEAKABLE.test(sentence));
}

function bounded(sentence: string): string[] {
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > SENTENCE_MAX) {
    const head = rest.slice(0, SENTENCE_MAX);
    const comma = head.lastIndexOf(",");
    const space = head.lastIndexOf(" ");
    const cut = comma > 0 ? comma + 1 : space > 0 ? space : SENTENCE_MAX;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}
