const EN_STOP = new Set([
  "a", "about", "actually", "again", "already", "also", "am", "an", "and", "any", "anything",
  "are", "around", "as", "ask", "at", "back", "basically", "be", "been", "being", "but", "by",
  "can", "check", "checking", "confirm", "could", "did", "do", "does", "doing", "done", "else",
  "for", "from", "get", "give", "go", "going", "gonna", "good", "got", "great", "had", "has",
  "have", "he", "hello", "help", "her", "here", "hey", "hi", "him", "his", "hmm", "how", "i",
  "if", "in", "into", "is", "it", "its", "just", "kindly", "know", "let", "like", "look", "make",
  "maybe", "me", "my", "need", "no", "not", "now", "of", "oh", "ok", "okay", "on", "open", "or",
  "our", "out", "please", "pls", "plz", "quick", "quickly", "really", "recall", "remember",
  "remind", "run", "running", "said", "say", "see", "she", "should", "show", "simply", "so",
  "some", "start", "still", "sure", "tell", "than", "thank", "thanks", "that", "the", "their",
  "them", "then", "there", "these", "they", "thing", "things", "think", "this", "to", "too",
  "try", "uh", "um", "up", "us", "use", "using", "want", "was", "way", "we", "well", "were",
  "what", "when", "where", "which", "who", "whom", "whose", "why", "will", "with", "would",
  "yeah", "yep", "yes", "you", "your",
]);

const EN_TEMPORAL = new Set([
  "current", "currently", "last", "lately", "latest", "newest", "nowadays", "recent", "recently",
  "today", "yesterday",
]);

const KO_INTERROGATIVES = [
  "\uC5B8\uC81C", "\uBB50", "\uBB50\uC57C", "\uBB50\uC9C0", "\uBB34\uC5C7", "\uBB34\uC2A8",
  "\uBB58", "\uC5B4\uB514", "\uC5B4\uB514\uC57C", "\uC5B4\uB514\uC11C", "\uB204\uAD6C",
  "\uB204\uAC00", "\uC5B4\uB5BB\uAC8C", "\uC5B4\uB5A4", "\uC5B4\uB290", "\uC5BC\uB9C8",
  "\uBA87", "\uC65C",
];

const KO_FILLERS = [
  "\uADF8\uB9AC\uACE0", "\uADF8\uB7F0\uB370", "\uADF8\uB798\uC11C", "\uADF8\uB0E5",
  "\uADF8\uAC70", "\uADF8\uAC83", "\uC774\uAC70", "\uC774\uAC83", "\uC800\uAC70", "\uC800\uAC83",
  "\uB2E4\uC2DC", "\uD639\uC2DC", "\uC880", "\uC9C0\uAE08", "\uBC14\uB85C", "\uBA3C\uC800",
  "\uC77C\uB2E8", "\uC7A0\uAE50", "\uC7A0\uC2DC", "\uBE68\uB9AC", "\uC5BC\uB978", "\uC544\uB9C8",
  "\uC815\uB9D0", "\uC9C4\uC9DC", "\uB108\uBB34", "\uC644\uC804", "\uD55C\uBC88", "\uC548\uB155",
  "\uC548\uB155\uD558\uC138\uC694", "\uACE0\uB9C8\uC6CC", "\uAC10\uC0AC", "\uC751", "\uB124",
  "\uC544", "\uC5B4", "\uC74C", "\uC790", "\uC800\uAE30", "\uC788\uC796\uC544",
  "\uC54C\uC558\uC5B4", "\uC54C\uACA0\uC5B4",
];

const KO_REQUEST_VERBS = [
  "\uC54C\uB824\uC918", "\uC54C\uB824", "\uC54C\uB824\uC8FC\uC138\uC694", "\uB9D0\uD574\uC918",
  "\uB9D0\uD574\uC8FC\uC138\uC694", "\uAE30\uC5B5\uB098", "\uAE30\uC5B5\uD574",
  "\uAE30\uC5B5\uD558\uB2C8", "\uD574\uC918", "\uD574\uC8FC\uC138\uC694", "\uD574\uBD10",
  "\uD574\uBCF4\uC790", "\uD574\uC918\uC694", "\uD558\uAE30\uB85C", "\uD588\uC9C0",
  "\uD588\uC5B4", "\uD588\uB098", "\uD588\uB358", "\uD558\uB294", "\uD558\uACE0",
  "\uD558\uC790", "\uD558\uC138\uC694", "\uD560\uAC8C", "\uD560\uAE4C", "\uBD10\uC918",
  "\uBD10\uC8FC\uC138\uC694", "\uBCF4\uC5EC\uC918", "\uD655\uC778\uD574\uC918",
  "\uD655\uC778\uD574", "\uC9C4\uD589\uD574\uC918", "\uC9C4\uD589\uD574",
  "\uC2E4\uD589\uD574\uC918", "\uC2E4\uD589\uD574", "\uCC98\uB9AC\uD574\uC918",
  "\uCC98\uB9AC\uD574", "\uB3CC\uB824\uC918", "\uB3CC\uB824", "\uC62C\uB824\uC918",
  "\uB9CC\uB4E4\uC5B4\uC918", "\uC815\uB9AC\uD574\uC918", "\uCC3E\uC544\uC918",
  "\uBD80\uD0C1\uD574", "\uBD80\uD0C1\uD574\uC694", "\uB3C4\uC640\uC918",
];

const KO_PARTICLES = [
  "\uC73C\uB85C\uB294", "\uC5D0\uC11C\uB294", "\uC774\uB77C\uACE0", "\uC774\uC5C8\uC9C0",
  "\uC600\uB354\uB77C", "\uC774\uB354\uB77C", "\uC5D0\uAC8C\uC11C", "\uC774\uC5D0\uC694",
  "\uC785\uB2C8\uB2E4", "\uC774\uC5C8\uC5B4", "\uC774\uC5C8\uC5B4\uC694", "\uC778\uAC00\uC694",
  "\uC778\uC9C0\uC694", "\uC5D0\uC11C", "\uC5D0\uAC8C", "\uC73C\uB85C", "\uC774\uC57C",
  "\uC774\uC9C0", "\uC600\uC9C0", "\uC778\uAC00", "\uC778\uC9C0", "\uC774\uB791",
  "\uD558\uACE0", "\uBD80\uD130", "\uAE4C\uC9C0", "\uCC98\uB7FC", "\uB77C\uACE0",
  "\uC608\uC694", "\uC774\uB2E4", "\uD55C\uD14C", "\uB3C4\uB85D", "\uB9CC\uD07C",
  "\uBCF4\uB2E4", "\uC740", "\uB294", "\uC774", "\uAC00", "\uC744", "\uB97C", "\uC758",
  "\uC5D0", "\uB85C", "\uC640", "\uACFC", "\uB3C4", "\uB9CC", "\uC57C", "\uB791", "\uC694",
];

const KO_REQUEST_ENDINGS = [
  "\uD574\uC8FC\uC138\uC694", "\uD574\uC918\uC694", "\uD574\uC8FC\uB77C", "\uD574\uC918",
  "\uD574\uBD10\uC694", "\uD574\uBCF4\uC790", "\uD574\uBD10", "\uD558\uC138\uC694",
  "\uD569\uC2DC\uB2E4", "\uD558\uC790", "\uD574\uC694", "\uD588\uC5B4\uC694", "\uD588\uC5B4",
  "\uD588\uC9C0", "\uD558\uB294", "\uD560\uB798", "\uC8FC\uC138\uC694", "\uC918\uC694",
  "\uC918", "\uD574",
];

const KO_TEMPORAL = new Set([
  "\uCD5C\uADFC", "\uCD5C\uC2E0", "\uC694\uC998", "\uB9C8\uC9C0\uB9C9", "\uBC29\uAE08",
  "\uD604\uC7AC", "\uC5B4\uC81C", "\uC624\uB298",
]);

const KO_STOP = new Set([
  ...KO_INTERROGATIVES,
  ...KO_FILLERS,
  ...KO_REQUEST_VERBS,
  ...KO_PARTICLES,
]);

const KO_SUFFIXES = [...new Set([...KO_REQUEST_ENDINGS, ...KO_PARTICLES])].sort(
  (left, right) => right.length - left.length,
);

const RAW_TOKEN_RE = /[\p{L}\p{N}]+/gu;
const SCRIPT_SPLIT_RE =
  /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3]+|[0-9]+|[^\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A30-9]+/gu;
const HANGUL_RE = /^[\uAC00-\uD7A3]+$/;
const CJK_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3]/;
const ACRONYM_RE = /^[A-Z]{2,}$/;
const DIGITS_RE = /^[0-9]+$/;
const ASCII_WORD_RE = /^[a-z]+$/;
const DOUBLE_CONSONANT_RE = /([^aeiou])\1$/;

export interface ContentTerm {
  readonly term: string;
  readonly isCjk: boolean;
  readonly isAcronym: boolean;
  readonly wordLength: number;
}

export interface TokenizedQuery {
  readonly terms: readonly ContentTerm[];
  readonly words: readonly string[];
  readonly isTemporal: boolean;
  readonly fallbackUsed: boolean;
}

interface ParsedWord {
  readonly word: string;
  readonly isCjk: boolean;
  readonly isAcronym: boolean;
  readonly wordLength: number;
}

export function stemEnglish(word: string): string {
  const lower = word.toLowerCase();
  if (!ASCII_WORD_RE.test(lower) || lower.length < 4) return lower;

  let current = lower;
  if (current.endsWith("ies") && current.length >= 5) {
    current = `${current.slice(0, -3)}y`;
  } else if (/(?:sh|ch|x|z|s)es$/.test(current) && current.length >= 5) {
    current = current.slice(0, -2);
  } else if (
    current.endsWith("s") &&
    !current.endsWith("ss") &&
    !current.endsWith("us") &&
    !current.endsWith("is") &&
    current.length >= 4
  ) {
    current = current.slice(0, -1);
  }

  if (current.endsWith("ment") && current.length >= 7) {
    return current.slice(0, -4);
  }
  if (current.endsWith("ion") && current.length >= 6) {
    return current.slice(0, -3);
  }
  if (current.endsWith("ing") && current.length >= 6) {
    const stem = current.slice(0, -3);
    return undoubleConsonant(stem);
  }
  if (current.endsWith("ed") && current.length >= 5) {
    const stem = current.slice(0, -2);
    return undoubleConsonant(stem);
  }
  if (current.endsWith("ly") && current.length >= 5) {
    return current.slice(0, -2);
  }
  return current;
}

export function stripKoreanSuffix(word: string): string {
  for (const suffix of KO_SUFFIXES) {
    if (word.length - suffix.length >= 2 && word.endsWith(suffix)) {
      return word.slice(0, word.length - suffix.length);
    }
  }
  return word;
}

export function tokenizeQuery(query: string): TokenizedQuery {
  const kept: ParsedWord[] = [];
  const fallback: ParsedWord[] = [];
  let isTemporal = false;

  for (const raw of query.match(RAW_TOKEN_RE) ?? []) {
    for (const part of raw.match(SCRIPT_SPLIT_RE) ?? []) {
      if (DIGITS_RE.test(part)) {
        const parsed: ParsedWord = { word: part, isCjk: false, isAcronym: false, wordLength: part.length };
        kept.push(parsed);
        fallback.push(parsed);
        continue;
      }

      if (CJK_RE.test(part)) {
        const stripped = HANGUL_RE.test(part) ? stripKoreanSuffix(part) : part;
        if (KO_TEMPORAL.has(part) || KO_TEMPORAL.has(stripped)) {
          isTemporal = true;
        }
        const parsed: ParsedWord = {
          word: stripped,
          isCjk: true,
          isAcronym: false,
          wordLength: stripped.length,
        };
        fallback.push(parsed);
        if (KO_STOP.has(part) || KO_STOP.has(stripped) || KO_TEMPORAL.has(part) || KO_TEMPORAL.has(stripped)) {
          continue;
        }
        kept.push(parsed);
        continue;
      }

      const lower = part.toLowerCase();
      const isAcronym = ACRONYM_RE.test(part) && !EN_STOP.has(lower) && !EN_TEMPORAL.has(lower);
      if (isAcronym) {
        const parsed: ParsedWord = { word: lower, isCjk: false, isAcronym: true, wordLength: part.length };
        kept.push(parsed);
        fallback.push(parsed);
        continue;
      }

      if (EN_TEMPORAL.has(lower)) {
        isTemporal = true;
      }

      const stemmed = stemEnglish(lower);
      const fallbackParsed: ParsedWord = {
        word: stemmed,
        isCjk: false,
        isAcronym: false,
        wordLength: lower.length,
      };
      if (stemmed.length >= 2) {
        fallback.push(fallbackParsed);
      }

      if (EN_STOP.has(lower) || EN_STOP.has(stemmed) || EN_TEMPORAL.has(lower) || stemmed.length < 2) {
        continue;
      }
      kept.push(fallbackParsed);
    }
  }

  const fallbackUsed = kept.length === 0 && fallback.length > 0;
  const activeWords = fallbackUsed ? fallback : kept;

  const words: string[] = [];
  const seenWords = new Set<string>();
  const termMap = new Map<string, ContentTerm>();

  for (const entry of activeWords) {
    if (!seenWords.has(entry.word)) {
      seenWords.add(entry.word);
      words.push(entry.word);
    }
    for (const expanded of expandWord(entry.word, entry.isCjk)) {
      const existing = termMap.get(expanded);
      if (existing === undefined) {
        termMap.set(expanded, {
          term: expanded,
          isCjk: entry.isCjk,
          isAcronym: entry.isAcronym,
          wordLength: entry.wordLength,
        });
      } else {
        termMap.set(expanded, {
          term: expanded,
          isCjk: existing.isCjk || entry.isCjk,
          isAcronym: existing.isAcronym || entry.isAcronym,
          wordLength: Math.max(existing.wordLength, entry.wordLength),
        });
      }
    }
  }

  return {
    terms: [...termMap.values()],
    words,
    isTemporal,
    fallbackUsed,
  };
}

export function tokenizeDocument(text: string): { readonly terms: string[]; readonly contentLength: number } {
  const terms: string[] = [];
  let contentLength = 0;

  for (const raw of text.match(RAW_TOKEN_RE) ?? []) {
    for (const part of raw.match(SCRIPT_SPLIT_RE) ?? []) {
      if (DIGITS_RE.test(part)) {
        terms.push(part);
        contentLength += 1;
        continue;
      }

      if (CJK_RE.test(part)) {
        const stripped = HANGUL_RE.test(part) ? stripKoreanSuffix(part) : part;
        const expanded = expandWord(stripped, true);
        terms.push(...expanded);
        if (!KO_STOP.has(part) && !KO_STOP.has(stripped)) {
          contentLength += expanded.length;
        }
        continue;
      }

      const lower = part.toLowerCase();
      const isAcronym = ACRONYM_RE.test(part) && !EN_STOP.has(lower);
      const token = isAcronym ? lower : stemEnglish(lower);
      if (token.length < 2) continue;
      terms.push(token);
      if (!EN_STOP.has(lower) && !EN_STOP.has(token)) {
        contentLength += 1;
      }
    }
  }

  return { terms, contentLength };
}

export function extractNormalizedWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(RAW_TOKEN_RE) ?? []) {
    for (const part of raw.match(SCRIPT_SPLIT_RE) ?? []) {
      if (DIGITS_RE.test(part)) {
        out.push(part);
        continue;
      }
      if (CJK_RE.test(part)) {
        const stripped = HANGUL_RE.test(part) ? stripKoreanSuffix(part) : part;
        if (!KO_STOP.has(part) && !KO_STOP.has(stripped)) {
          out.push(stripped);
        }
        continue;
      }
      const lower = part.toLowerCase();
      const isAcronym = ACRONYM_RE.test(part) && !EN_STOP.has(lower);
      const token = isAcronym ? lower : stemEnglish(lower);
      if (token.length >= 2 && !EN_STOP.has(lower)) {
        out.push(token);
      }
    }
  }
  return out;
}

export function buildFtsField(text: string): string {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const term of tokenizeDocument(text).terms) {
    if (seen.has(term)) continue;
    seen.add(term);
    tokens.push(term);
  }
  return tokens.join(" ");
}

function expandWord(word: string, isCjk: boolean): string[] {
  if (!isCjk || word.length <= 2) return [word];
  const bigrams: string[] = [];
  for (let index = 0; index + 2 <= word.length; index += 1) {
    bigrams.push(word.slice(index, index + 2));
  }
  return bigrams;
}

function undoubleConsonant(stem: string): string {
  if (stem.length >= 4 && DOUBLE_CONSONANT_RE.test(stem)) {
    return stem.slice(0, -1);
  }
  return stem;
}
