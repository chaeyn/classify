// Copyright 2026 EmpirioLabs.ai LLC. Licensed under the Apache License, Version 2.0.
// Ported to TypeScript for Classify; see docs/PROVENANCE.md.

export const CANORA_VOCAB: Readonly<Record<string, number>> = {
  ";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6, "\u2014": 9, "…": 10, "\"": 11, "(": 12, ")": 13, "“": 14, "”": 15,
  " ": 16, "\u0303": 17, "ʣ": 18, "ʥ": 19, "ʦ": 20, "ʨ": 21, "ᵝ": 22, "ꭧ": 23, A: 24, I: 25, O: 31, Q: 33, S: 35,
  T: 36, W: 39, Y: 41, "ᵊ": 42, a: 43, b: 44, c: 45, d: 46, e: 47, f: 48, h: 50, i: 51, j: 52, k: 53, l: 54, m: 55,
  n: 56, o: 57, p: 58, q: 59, r: 60, s: 61, t: 62, u: 63, v: 64, w: 65, x: 66, y: 67, z: 68, "ɑ": 69, "ɐ": 70, "ɒ": 71,
  "æ": 72, "β": 75, "ɔ": 76, "ɕ": 77, "ç": 78, "ɖ": 80, "ð": 81, "ʤ": 82, "ə": 83, "ɚ": 85, "ɛ": 86, "ɜ": 87, "ɟ": 90,
  "ɡ": 92, "ɥ": 99, "ɨ": 101, "ɪ": 102, "ʝ": 103, "ɯ": 110, "ɰ": 111, "ŋ": 112, "ɳ": 113, "ɲ": 114, "ɴ": 115, "ø": 116,
  "ɸ": 118, "θ": 119, "œ": 120, "ɹ": 123, "ɾ": 125, "ɻ": 126, "ʁ": 128, "ɽ": 129, "ʂ": 130, "ʃ": 131, "ʈ": 132,
  "ʧ": 133, "ʊ": 135, "ʋ": 136, "ʌ": 138, "ɣ": 139, "ɤ": 140, "χ": 142, "ʎ": 143, "ʒ": 147, "ʔ": 148, "ˈ": 156,
  "ˌ": 157, "ː": 158, "ʰ": 162, "ʲ": 164, "↓": 169, "→": 171, "↗": 172, "↘": 173, "ᵻ": 177,
};

const ONSETS = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"] as const;
const NUCLEI = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi",
  "yu", "eu", "ui", "i"] as const;
const CODAS = ["", "g", "kk", "gs", "n", "nj", "nh", "d", "l", "lg", "lm", "lb", "ls", "lt", "lp", "lh", "m", "b", "bs",
  "s", "ss", "ng", "j", "ch", "k", "t", "p", "h"] as const;
type Onset = (typeof ONSETS)[number];
type Nucleus = (typeof NUCLEI)[number];
type Coda = (typeof CODAS)[number];

interface Syllable {
  onset: Onset;
  readonly nucleus: Nucleus;
  coda: Coda;
  readonly char: string;
}

const VOWEL_IPA: Readonly<Record<Nucleus, string>> = {
  a: "a", ae: "e", ya: "ja", yae: "je", eo: "ʌ", e: "e", yeo: "jʌ", ye: "je", o: "o", wa: "wa", wae: "we", oe: "we",
  yo: "jo", u: "u", wo: "wʌ", we: "we", wi: "wi", yu: "ju", eu: "ɯ", ui: "ɰi", i: "i",
};
const DEGLIDE: Partial<Record<Nucleus, string>> = { ya: "a", yae: "e", yeo: "ʌ", ye: "e", yo: "o", yu: "u" };
const Y_NUCLEI: ReadonlySet<Nucleus> = new Set(["ya", "yae", "yeo", "ye", "yo", "yu", "i", "wi"]);
const ONSET_IPA: Readonly<Record<Onset, string>> = {
  g: "k", kk: "ʔk", k: "kʰ", d: "t", tt: "ʔt", t: "tʰ", b: "p", pp: "ʔp", p: "pʰ", j: "ʨ", jj: "ʔʨ", ch: "ʨʰ", s: "s",
  ss: "ʔs", h: "h", n: "n", m: "m", r: "ɾ", "": "",
};
const VOICED_LENIS: Partial<Record<Onset, string>> = { g: "ɡ", d: "d", b: "b", j: "ʥ" };
const CODA_IPA: Partial<Record<Coda, string>> = { g: "k", d: "t", b: "p", n: "n", l: "l", m: "m", ng: "ŋ" };
const VOICED_CODAS: ReadonlySet<Coda> = new Set(["", "n", "l", "m", "ng"]);

const NEUTRAL: Readonly<Record<Coda, Coda>> = {
  g: "g", kk: "g", k: "g", gs: "g", n: "n", nj: "n", nh: "n", d: "d", s: "d", ss: "d", j: "d", ch: "d", t: "d", h: "d",
  l: "l", lg: "g", lm: "m", lb: "l", ls: "l", lt: "l", lp: "b", lh: "l", m: "m", b: "b", p: "b", bs: "b", ng: "ng", "": "",
};
const H_FINAL_BASE: Partial<Record<Coda, Coda>> = { h: "", nh: "n", lh: "l" };
const H_ASPIRATED: Partial<Record<Onset, Onset>> = { g: "k", d: "t", j: "ch" };
const ASPIRATION: Partial<Record<Coda, readonly [Coda, Onset]>> = {
  g: ["", "k"], kk: ["", "k"], k: ["", "k"], gs: ["g", "k"], lg: ["l", "k"], d: ["", "t"], s: ["", "t"], ss: ["", "t"],
  j: ["", "ch"], ch: ["", "ch"], t: ["", "t"], b: ["", "p"], p: ["", "p"], bs: ["b", "p"], lb: ["l", "p"], nj: ["n", "ch"],
};
const PALATAL: Partial<Record<Coda, readonly [Coda, Onset]>> = { d: ["", "j"], t: ["", "ch"], lt: ["l", "ch"] };
const LIAISON: Partial<Record<Coda, readonly [Coda, Onset]>> = {
  g: ["", "g"], kk: ["", "kk"], n: ["", "n"], d: ["", "d"], l: ["", "r"], m: ["", "m"], b: ["", "b"], s: ["", "s"],
  ss: ["", "ss"], j: ["", "j"], ch: ["", "ch"], k: ["", "k"], t: ["", "t"], p: ["", "p"], h: ["", "h"],
  gs: ["g", "ss"], nj: ["n", "j"], lg: ["l", "g"], lm: ["l", "m"], lb: ["l", "b"], ls: ["l", "ss"], lt: ["l", "t"],
  lp: ["l", "p"], bs: ["b", "ss"],
};
const STOPS: ReadonlySet<Coda> = new Set(["g", "d", "b"]);
const NASAL: Partial<Record<Coda, Coda>> = { g: "ng", d: "n", b: "m" };
const TENSE: Partial<Record<Onset, Onset>> = { g: "kk", d: "tt", b: "pp", s: "ss", j: "jj" };

const SINO_DIGITS = ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const SINO_UNITS = [[10n ** 12n, "조"], [10n ** 8n, "억"], [10n ** 4n, "만"], [1n, ""]] as const;
const SINO_SMALL_UNITS = [[1000, "천"], [100, "백"], [10, "십"]] as const;
const NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];
const NATIVE_UNITS = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const NATIVE_COUNTERS: readonly string[] = ["번째", "시간", "켤레", "송이", "그루", "그릇", "가지", "군데", "사람", "마리",
  "개", "명", "권", "잔", "병", "대", "벌", "장", "채", "척", "살", "시", "달", "번", "곳", "통", "줄", "쌍"];
const COUNTERS = [...NATIVE_COUNTERS, "년", "월", "일", "분", "초", "원", "층", "호", "개월", "주", "세", "회", "차", "인분",
  "학년", "쪽", "페이지", "도", "점", "등", "위", "명분", "배"].toSorted((a, b) => b.length - a.length);
const LETTER_NAMES: Readonly<Record<string, string>> = {
  A: "에이", B: "비", C: "씨", D: "디", E: "이", F: "에프", G: "지", H: "에이치", I: "아이", J: "제이", K: "케이", L: "엘",
  M: "엠", N: "엔", O: "오", P: "피", Q: "큐", R: "알", S: "에스", T: "티", U: "유", V: "브이", W: "더블유", X: "엑스",
  Y: "와이", Z: "지",
};
const UNIT_WORDS: Readonly<Record<string, string>> = {
  km: "킬로미터", cm: "센티미터", mm: "밀리미터", m: "미터", kg: "킬로그램", g: "그램", mg: "밀리그램", ml: "밀리리터",
  l: "리터", L: "리터", "°C": "도", "°": "도", "%": "퍼센트", $: "달러", "€": "유로", "¥": "엔", "₩": "원",
  MB: "메가바이트", GB: "기가바이트",
};
const BOUND_TENSE = ["수", "것", "거", "건", "걸", "게", "데", "줄", "지"];
const NOUNS_ENDING_UI: ReadonlySet<string> = new Set(["회의", "주의", "동의", "정의", "거의", "합의", "논의", "강의", "문의",
  "의의", "협의", "결의", "건의", "모의", "예의", "신의", "호의", "유의", "창의", "제의", "심의", "토의", "편의", "질의",
  "적의", "선의", "악의", "본의", "고의", "부의", "추의", "민의"]);

const EM = "\u2014";
const SENTENCE_ENDS = ".!?…";
const MARKS_BY_STRENGTH = ["?", "!", "…", ".", ";", ":", EM, ","];

const SPACE = String.raw`[\p{White_Space}\x1c-\x1f]`;
const DIGIT = String.raw`\p{Nd}`;
const AMOUNT = `${DIGIT}[${DIGIT},]*`;
const NO_WORD_BEFORE = String.raw`(?<![\p{L}\p{N}_])`;
const NO_WORD_AFTER = String.raw`(?![\p{L}\p{N}_])`;
const SPACES = new RegExp(`${SPACE}+`, "gu");
const EDGE_SPACES = new RegExp(`^${SPACE}+|${SPACE}+$`, "gu");
const TRAILING_SPACES = new RegExp(`${SPACE}+$`, "u");
const SPACED_DASH = new RegExp(String.raw`${SPACE}[\-\u2013\u2014]+${SPACE}`, "gu");
const DATE = new RegExp(
  String.raw`${NO_WORD_BEFORE}(${DIGIT}{4})[-./]${SPACE}?(${DIGIT}{1,2})[-./]${SPACE}?(${DIGIT}{1,2})\.?`, "gu");
const TIME = new RegExp(`${NO_WORD_BEFORE}(${DIGIT}{1,2}):(${DIGIT}{2})${NO_WORD_AFTER}`, "gu");
const MONEY = new RegExp(String.raw`([$€¥₩])${SPACE}?(${AMOUNT})(?:\.(${DIGIT}+))?`, "gu");
const DECIMAL_UNIT = new RegExp(
  String.raw`(${AMOUNT})\.(${DIGIT}+)${SPACE}?(%|km|cm|mm|kg|mg|ml|m|g|l|L|°C|°)(?![A-Za-z])`, "gu");
const UNIT = new RegExp(`(${AMOUNT})${SPACE}?(%|km|cm|mm|kg|mg|ml|m|g|l|L|°C|°|MB|GB)(?![A-Za-z])`, "gu");
const DECIMAL = new RegExp(String.raw`(${AMOUNT})\.(${DIGIT}+)`, "gu");
const COUNTED = new RegExp(`(${AMOUNT})${SPACE}?(${COUNTERS.join("|")})`, "gu");
const LONG_DIGITS = new RegExp(`${DIGIT}{7,}`, "gu");
const NUMBER = new RegExp(AMOUNT, "gu");
const ONE_DIGIT = /\p{Nd}/u;
const PUNCTUATION_RUN = /([;:,.!?…\u2014"()[\]{}¿¡]+)/u;

const strip = (text: string): string => text.replace(EDGE_SPACES, "");
const cleanSpaces = (text: string): string => strip(text.replace(SPACES, " "));
const splitWords = (text: string): string[] => text.split(SPACES).filter((word) => word !== "");
const sinoDigit = (digit: number): string => SINO_DIGITS[digit] ?? "";

function digitValue(digit: string): number {
  const code = digit.codePointAt(0) ?? 0;
  let zero = code;
  while (ONE_DIGIT.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return (code - zero) % 10;
}

function numberValue(amount: string): bigint {
  let value = 0n;
  for (const char of amount) if (char !== ",") value = value * 10n + BigInt(digitValue(char));
  return value;
}

function sino(n: bigint): string {
  if (n === 0n) return "영";
  if (n >= 10n ** 16n) return Array.from(n.toString()).map((digit) => sinoDigit(Number(digit))).join("");
  let rest = n;
  let out = "";
  for (const [value, unit] of SINO_UNITS) {
    const count = rest / value;
    rest %= value;
    if (count === 0n) continue;
    out += (unit === "만" && count === 1n ? "" : sinoBelow10000(Number(count))) + unit;
  }
  return out;
}

function sinoBelow10000(n: number): string {
  let rest = n;
  let out = "";
  for (const [value, name] of SINO_SMALL_UNITS) {
    const count = Math.floor(rest / value);
    rest %= value;
    if (count) out += (count === 1 ? "" : sinoDigit(count)) + name;
  }
  return rest ? out + sinoDigit(rest) : out;
}

function native(n: bigint): string | undefined {
  if (n < 1n || n > 99n) return undefined;
  if (n === 20n) return "스무";
  return (NATIVE_TENS[Number(n / 10n)] ?? "") + (NATIVE_UNITS[Number(n % 10n)] ?? "");
}

function numberWithCounter(amount: string, counter: string): string {
  const n = numberValue(amount);
  if (counter === "번째" && n === 1n) return "첫번째";
  if (counter === "월") return `${n === 6n ? "유" : n === 10n ? "시" : sino(n)}월`;
  const word = NATIVE_COUNTERS.includes(counter) ? native(n) : undefined;
  return (word ?? sino(n)) + counter;
}

function decimal(whole: string, fraction: string): string {
  return `${sino(numberValue(whole))}점${Array.from(fraction).map((digit) => sinoDigit(digitValue(digit))).join("")}`;
}

const unitWord = (unit: string): string => UNIT_WORDS[unit] ?? "";

function unifyPunctuation(text: string): string {
  return cleanSpaces(text
    .replaceAll("…", "...")
    .replaceAll("\u00a0", " ")
    .replaceAll("\u202f", " ")
    .replace(/[\u2018\u2019\u201a\u201b\u02bc\u00b4`]/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2039\u203a"]/gu, "\"")
    .replace(SPACED_DASH, ` ${EM} `)
    .replace(/[\u2013\u2014]/gu, ` ${EM} `)
    .replace(/\.{3,}/gu, "…")
    .replace(/[!?]{2,}/gu, (marks) => marks.charAt(0)));
}

function keepFinalPunct(original: string, normalized: string): string {
  const mark = original.replace(TRAILING_SPACES, "").at(-1);
  const end = normalized.at(-1);
  const swallowed = mark !== undefined && SENTENCE_ENDS.includes(mark) && end !== undefined && !SENTENCE_ENDS.includes(end);
  return swallowed ? normalized + mark : normalized;
}

export function normalize(text: string): string {
  const spoken = unifyPunctuation(text.normalize("NFC"))
    .replace(DATE, (whole: string, year: string, month: string, day: string) => {
      const monthValue = numberValue(month);
      if (monthValue < 1n || monthValue > 12n) return whole;
      return `${sino(numberValue(year))}년 ${numberWithCounter(month, "월")} ${sino(numberValue(day))}일`;
    })
    .replace(TIME, (whole: string, hour: string, minute: string) => {
      const minutes = numberValue(minute);
      if (numberValue(hour) >= 25n || minutes >= 60n) return whole;
      return numberWithCounter(hour, "시") + (minutes === 0n ? "" : ` ${sino(minutes)}분`);
    })
    .replace(MONEY, (_: string, symbol: string, amount: string, fraction: string | undefined) =>
      `${fraction === undefined ? sino(numberValue(amount)) : decimal(amount, fraction)} ${unitWord(symbol)}`)
    .replace(DECIMAL_UNIT, (_: string, whole: string, fraction: string, unit: string) =>
      `${decimal(whole, fraction)} ${unitWord(unit)}`)
    .replace(UNIT, (_: string, amount: string, unit: string) => `${sino(numberValue(amount))} ${unitWord(unit)}`)
    .replace(DECIMAL, (_: string, whole: string, fraction: string) => decimal(whole, fraction))
    .replace(COUNTED, (_: string, amount: string, counter: string) => numberWithCounter(amount, counter))
    .replace(LONG_DIGITS, (digits) => Array.from(digits).map((digit) => digit === "0" ? "공" : sinoDigit(digitValue(digit))).join(""))
    .replace(NUMBER, (amount) => sino(numberValue(amount)))
    .replaceAll("&", " 앤 ")
    .replaceAll("+", " 플러스 ")
    .replaceAll("=", " 는 ")
    .replaceAll("@", " 골뱅이 ")
    .replace(/[A-Za-z]+/g, (word) => Array.from(word).map((letter) => LETTER_NAMES[letter.toUpperCase()] ?? "").join(""));
  return keepFinalPunct(text, cleanSpaces(spoken));
}

function decompose(word: string): Syllable[] {
  const syllables: Syllable[] = [];
  for (const char of word) {
    const index = (char.codePointAt(0) ?? 0) - 0xac00;
    const onset = ONSETS[Math.floor(index / 588)];
    const nucleus = NUCLEI[Math.floor((index % 588) / 28)];
    const coda = CODAS[index % 28];
    if (index >= 0 && onset !== undefined && nucleus !== undefined && coda !== undefined) {
      syllables.push({ onset, nucleus, coda, char });
    }
  }
  return syllables;
}

function boundary(a: Syllable, b: Syllable): void {
  const hBase = H_FINAL_BASE[a.coda];
  const aspiration = b.onset === "h" ? ASPIRATION[a.coda] : undefined;
  if (hBase !== undefined) {
    const aspirated = H_ASPIRATED[b.onset];
    if (aspirated !== undefined) [b.onset, a.coda] = [aspirated, hBase];
    else if (b.onset === "s") [b.onset, a.coda] = ["ss", hBase];
    else if (b.onset === "n") a.coda = hBase || "n";
    else if (b.onset === "") a.coda = hBase;
    else a.coda = hBase || "d";
  } else if (aspiration !== undefined) {
    const [rest, onset] = aspiration;
    a.coda = rest;
    b.onset = onset === "t" && b.nucleus === "i" ? "ch" : onset;
    return;
  }
  if (b.onset === "") {
    const moved = (b.nucleus === "i" ? PALATAL[a.coda] : undefined) ?? LIAISON[a.coda];
    if (moved !== undefined) {
      [a.coda, b.onset] = moved;
      return;
    }
  }
  let coda: Coda = a.coda === "lg" && b.onset === "g" ? "l" : a.coda === "lb" && a.char === "밟" ? "b" : NEUTRAL[a.coda];
  let onset: Onset = b.onset;
  if (onset === "r") {
    const nasal = NASAL[coda];
    if (coda === "m" || coda === "ng") onset = "n";
    else if (nasal !== undefined) [onset, coda] = ["n", nasal];
    else if (coda === "n") coda = "l";
  }
  const nasal = NASAL[coda];
  if (nasal !== undefined && (onset === "n" || onset === "m")) coda = nasal;
  if (coda === "l" && onset === "n") onset = "r";
  if (STOPS.has(coda)) onset = TENSE[onset] ?? onset;
  [a.coda, b.onset] = [coda, onset];
}

function pronounceWord(word: string, tenseFirst: boolean): Syllable[] {
  const syllables = decompose(word);
  const [first, ...rest] = syllables;
  if (first === undefined) return [];
  if (tenseFirst) first.onset = TENSE[first.onset] ?? first.onset;
  let last = first;
  for (const next of rest) {
    boundary(last, next);
    last = next;
  }
  last.coda = last.char === "밟" ? "b" : NEUTRAL[last.coda];
  return syllables;
}

function wordIpa(syllables: readonly Syllable[]): string {
  const word = syllables.map((syllable) => syllable.char).join("");
  let out = "";
  let prevVoiced = false;
  for (const [i, { onset, nucleus, coda }] of syllables.entries()) {
    const deglided = DEGLIDE[nucleus];
    let vowel: string;
    if (nucleus === "ui") {
      const particle = i === syllables.length - 1 && i > 0 && onset === "" && !NOUNS_ENDING_UI.has(word) && !word.endsWith("주의");
      vowel = i === 0 && onset === "" ? "ɰi" : particle ? "e" : "i";
    } else if (nucleus === "ye" && onset !== "" && onset !== "r") vowel = "e";
    else if ((onset === "j" || onset === "jj" || onset === "ch") && deglided !== undefined) vowel = deglided;
    else vowel = VOWEL_IPA[nucleus];
    const voiced = VOICED_LENIS[onset];
    let consonant: string;
    if ((onset === "s" || onset === "ss") && Y_NUCLEI.has(nucleus)) {
      consonant = onset === "s" ? "ɕ" : "ʔɕ";
      if (deglided !== undefined) vowel = deglided;
    } else if (voiced !== undefined && prevVoiced) consonant = voiced;
    else if (onset === "r" && syllables[i - 1]?.coda === "l") consonant = "l";
    else if (onset === "r" && !prevVoiced) consonant = "ɾ";
    else consonant = ONSET_IPA[onset];
    out += consonant + vowel + (CODA_IPA[coda] ?? "");
    prevVoiced = VOICED_CODAS.has(coda);
  }
  return out;
}

function chunk(text: string): { words: string; mark: string }[] {
  const out: { words: string; mark: string }[] = [];
  const parts = text.split(PUNCTUATION_RUN);
  for (let i = 0; i < parts.length; i += 2) {
    const words = strip(parts[i] ?? "");
    const punctuation = parts[i + 1] ?? "";
    const mark = MARKS_BY_STRENGTH.find((candidate) => punctuation.includes(candidate)) ?? "";
    const last = out.at(-1);
    if (words) out.push({ words, mark });
    else if (mark && last !== undefined && !last.mark) last.mark = mark;
  }
  return out;
}

function phonemizeNormalized(text: string): string {
  const pieces: string[] = [];
  for (const { words, mark } of chunk(text)) {
    const spoken = splitWords(words).filter((word) => decompose(word).length > 0);
    const ipa = spoken.map((word, k) => {
      const prev = k > 0 ? decompose(spoken[k - 1] ?? "").at(-1) : undefined;
      const tense = prev?.coda === "l" && BOUND_TENSE.some((bound) => word.startsWith(bound));
      return wordIpa(pronounceWord(word, tense));
    }).join(" ");
    if (ipa) pieces.push(mark === EM ? `${ipa} ${EM}` : ipa + mark);
  }
  const joined = cleanSpaces(pieces.join(" "));
  return cleanSpaces(Array.from(joined).filter((symbol) => Object.hasOwn(CANORA_VOCAB, symbol)).join(""));
}

export function phonemize(text: string): string {
  return phonemizeNormalized(normalize(text));
}
