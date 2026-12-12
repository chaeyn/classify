const STOP = new Set(
  [
    "a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our",
    "so than that the their them then there these they this to was we were what when where which who whom whose why will with would",
    "you your about again please tell know remember say said",
    "언제 뭐 뭐야 뭐지 무엇 무슨 어디 어디야 누구 누가 어떻게 어떤 얼마 몇 왜 그리고 그런데 그래서 다시 혹시 좀 알려줘 알려 말해줘 기억나",
  ]
    .join(" ")
    .split(" "),
);

const PARTICLES = [
  "으로는", "에서는", "이라고", "이었지", "였더라", "이더라", "에게서", "이에요", "입니다", "이었어",
  "에서", "에게", "으로", "이야", "이지", "였지", "인가", "인지", "이랑", "하고", "부터", "까지", "처럼", "라고", "예요", "이다", "한테",
  "은", "는", "이", "가", "을", "를", "의", "에", "로", "와", "과", "도", "만", "야", "랑",
].sort((left, right) => right.length - left.length);

const HANGUL = /^[가-힣]+$/;
const CJK = /[぀-ヿ㐀-鿿가-힣]/;

interface TermOptions {
  readonly plural?: boolean;
}

function words(text: string, options: TermOptions = {}): string[] {
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = informative(raw, options);
  return kept.length > 0 ? kept : raw;
}

function informative(tokens: readonly string[], options: TermOptions): string[] {
  const out: string[] = [];
  for (const raw of tokens) {
    for (const [index, part] of splitScripts(raw).entries()) {
      if (STOP.has(part)) continue;
      if (index > 0 && PARTICLES.includes(part)) continue;
      const stem = HANGUL.test(part) ? stemOf(part, options) : part;
      if (STOP.has(stem)) continue;
      if (!CJK.test(stem) && stem.length < 2 && !/\d/.test(stem)) continue;
      out.push(stem);
    }
  }
  return out;
}

export function terms(text: string, options: TermOptions = {}): string[] {
  const out: string[] = [];
  for (const word of words(text, options)) {
    if (!CJK.test(word) || word.length <= 2) {
      out.push(word);
      continue;
    }
    for (let index = 0; index + 2 <= word.length; index += 1) out.push(word.slice(index, index + 2));
  }
  return out;
}

function splitScripts(word: string): string[] {
  return word.match(/[぀-ヿ㐀-鿿가-힣]+|[^぀-ヿ㐀-鿿가-힣]+/gu) ?? [];
}

function stemOf(word: string, options: TermOptions): string {
  const stem = stripParticle(word);
  if (options.plural !== true) return stem;
  return stem.length >= 3 && stem.endsWith("들") ? stem.slice(0, -1) : stem;
}

function stripParticle(word: string): string {
  for (const particle of PARTICLES) {
    if (word.length - particle.length >= 2 && word.endsWith(particle)) return word.slice(0, word.length - particle.length);
  }
  return word;
}

export interface RankDoc<T> {
  readonly value: T;
  readonly text: string;
  readonly time: string;
}

export interface Ranked<T> {
  readonly value: T;
  readonly score: number;
  readonly matched: number;
  readonly coverage: number;
}

const K1 = 1.2;
const B = 0.75;

export function rank<T>(query: string, docs: readonly RankDoc<T>[]): Ranked<T>[] {
  const wanted = [...new Set(terms(query))];
  if (wanted.length === 0 || docs.length === 0) return [];
  const counted = docs.map((doc) => {
    const counts = new Map<string, number>();
    const all = terms(doc.text);
    for (const term of all) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { doc, counts, length: all.length };
  });
  const average = counted.reduce((sum, entry) => sum + entry.length, 0) / counted.length || 1;
  const idf = new Map<string, number>();
  for (const term of wanted) {
    let holders = 0;
    for (const entry of counted) if (entry.counts.has(term)) holders += 1;
    idf.set(term, Math.log(1 + (counted.length - holders + 0.5) / (holders + 0.5)));
  }
  const out: (Ranked<T> & { readonly time: string })[] = [];
  for (const entry of counted) {
    let score = 0;
    let matched = 0;
    for (const term of wanted) {
      const count = entry.counts.get(term) ?? 0;
      if (count === 0) continue;
      const termIdf = idf.get(term) ?? 0;
      matched += 1;
      score += (termIdf * count * (K1 + 1)) / (count + K1 * (1 - B + (B * entry.length) / average));
    }
    if (matched === 0) continue;
    out.push({ value: entry.doc.value, score, matched, coverage: matched / wanted.length, time: entry.doc.time });
  }
  return out.sort((left, right) =>
    right.score !== left.score ? right.score - left.score : left.time === right.time ? 0 : left.time < right.time ? 1 : -1,
  );
}

export function ftsQuery(query: string, cap = 8): string | null {
  const unique = [...new Set(words(query))].sort((left, right) => right.length - left.length).slice(0, cap);
  if (unique.length === 0) return null;
  return unique.map((word) => (CJK.test(word) ? `"${word}"*` : `"${word}"`)).join(" OR ");
}
