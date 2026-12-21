import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export interface FreeCommandContext {
  readonly cwd: string;
  readonly home: string;
  readonly secrets: string;
}

interface Stage {
  readonly argv: readonly string[];
  readonly piped: boolean;
  readonly expands: boolean;
}

const DISCARD = "/dev/null";
const SEPARATORS = new Set([";", "\n"]);
const WORD_END = new Set([" ", "\t", "\r", "\n", ";", "|", "&", "<", ">"]);
const EXPANDING = new Set(["*", "?", "[", "{"]);
const NUMBER = /^[-+]?\d+$/;

export function runsFree(command: string, context: FreeCommandContext): boolean {
  if (command.includes("$") || command.includes("`")) return false;
  const stages = parseStages(command);
  if (stages === null || stages.length === 0) return false;
  const folders = [context.cwd];
  for (const [index, stage] of stages.entries()) {
    const name = stage.argv[0];
    const args = stage.argv.slice(1);
    if (name === "classify" || name === "maru") continue;
    if (stage.expands) return false;
    if (name === "cd") {
      if (stage.piped || stages[index + 1]?.piped === true || args.length > 1 || args[0] === "-") return false;
      const targets = places(args[0] ?? "~", folders, context.home);
      if (targets === null) return false;
      folders.push(...targets);
      continue;
    }
    const paths = name !== undefined && Object.hasOwn(READERS, name) ? READERS[name]?.(args) : null;
    if (paths === null || paths === undefined) return false;
    for (const path of paths) {
      const found = places(path, folders, context.home);
      if (found === null || found.some((place) => offLimits(place, context.secrets))) return false;
    }
  }
  return true;
}

function places(word: string, folders: readonly string[], home: string): string[] | null {
  const found = folders.map((folder) => resolve(folder, word));
  if (word === "~") found.push(home);
  else if (word.startsWith("~/")) found.push(join(home, word.slice(2)));
  else if (word.startsWith("~")) return null;
  return found;
}

function offLimits(place: string, secrets: string): boolean {
  if (place !== DISCARD && (place.startsWith("/dev/") || place.startsWith("/proc/"))) return true;
  if (place === secrets) return true;
  try {
    return realpathSync(place) === realpathSync(secrets);
  } catch {
    return false;
  }
}

type Reader = (args: readonly string[]) => string[] | null;

const READERS: Readonly<Record<string, Reader>> = {
  ls: operands(/^-[A-Za-z1@%,]+$/),
  cat: operands(/^-[benstuv]+$/),
  head: operands(/^-(\d+|[cn][-+]?\d+|[qv])$/, { "-c": NUMBER, "-n": NUMBER }),
  tail: operands(/^-(\d+|[cn][-+]?\d+|[qvr])$/, { "-c": NUMBER, "-n": NUMBER }),
  wc: operands(/^-[clmw]+$/),
  sort: operands(/^-[bdfhnruV]+$/, { "-k": /^[\w.,]+$/, "-t": /^.$/ }),
  uniq: none(/^-[cdiu]+$/),
  grep: grepOperands,
  find: findOperands,
  stat: operands(/^-[FLlnqrsx]+$/, { "-f": /./, "-t": /./, "-c": /./ }),
  file: operands(/^-[bhiIL]+$/),
  du: operands(/^-[HLPacghkmsx]+$/, { "-d": NUMBER }),
  df: operands(/^-[HPabghiklmn]+$/),
  pwd: none(/^-[LP]$/),
  whoami: none(null),
  true: none(null),
  uname: none(/^-[amnprsv]+$/),
  date: (args) => (args.every((arg) => arg === "-u" || arg.startsWith("+")) ? [] : null),
  echo: () => [],
  which: (args) => (args.every((arg) => /^-[as]+$/.test(arg) || !arg.startsWith("-")) ? [] : null),
  basename: plainWords,
  dirname: plainWords,
  realpath: plainWords,
};

function operands(flags: RegExp, values: Readonly<Record<string, RegExp>> = {}): Reader {
  return (args) => {
    const paths: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index] ?? "";
      if (arg === "--") return [...paths, ...args.slice(index + 1)];
      const value = values[arg];
      if (value !== undefined) {
        if (!value.test(args[index + 1] ?? "")) return null;
        index += 1;
      } else if (arg.startsWith("-") && arg !== "-") {
        if (!flags.test(arg)) return null;
      } else paths.push(arg);
    }
    return paths;
  };
}

function none(flags: RegExp | null): Reader {
  return (args) => (args.every((arg) => flags !== null && flags.test(arg)) ? [] : null);
}

function plainWords(args: readonly string[]): string[] | null {
  return args.every((arg) => !arg.startsWith("-")) ? [] : null;
}

function grepOperands(args: readonly string[]): string[] | null {
  const words: string[] = [];
  let patterns = 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (/^-[EFGHchilnoqsvwx]+$/.test(arg) || /^-[ABCm]\d+$/.test(arg)) continue;
    if (/^-[ABCm]$/.test(arg) && /^\d+$/.test(args[index + 1] ?? "")) index += 1;
    else if (arg === "-e" && index + 1 < args.length) {
      index += 1;
      patterns += 1;
    } else if (arg.startsWith("-")) return null;
    else words.push(arg);
  }
  if (patterns > 0) return words;
  return words.length === 0 ? null : words.slice(1);
}

const FIND_TESTS = new Set(["-name", "-iname", "-path", "-ipath", "-type", "-maxdepth", "-mindepth", "-newer", "-size", "-mtime", "-mmin"]);
const FIND_WORDS = new Set(["-print", "-not", "!", "-o", "-or", "-a", "-and", "(", ")", "-empty"]);

function findOperands(args: readonly string[]): string[] | null {
  const paths: string[] = [];
  let index = 0;
  for (; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg.startsWith("-") || FIND_WORDS.has(arg)) break;
    paths.push(arg);
  }
  for (; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (FIND_WORDS.has(arg)) continue;
    if (!FIND_TESTS.has(arg) || index + 1 >= args.length) return null;
    index += 1;
    if (arg === "-newer") paths.push(args[index] ?? "");
  }
  return paths;
}

function parseStages(command: string): Stage[] | null {
  const stages: Stage[] = [];
  let argv: string[] = [];
  let piped = false;
  let expands = false;
  let token = "";
  let started = false;
  let plain = true;
  let quoting: "'" | '"' | null = null;

  const endToken = (): void => {
    if (started) argv.push(token);
    token = "";
    started = false;
    plain = true;
  };
  const endStage = (): boolean => {
    endToken();
    const filled = argv.length > 0;
    if (filled) stages.push({ argv, piped, expands });
    argv = [];
    expands = false;
    return filled;
  };

  for (let index = 0; index < command.length; index += 1) {
    const ch = command.charAt(index);
    const next = command.charAt(index + 1);
    if (quoting !== null) {
      if (ch === quoting) quoting = null;
      else if (quoting === '"' && ch === "\\" && next !== "") {
        token += next;
        index += 1;
      } else token += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quoting = ch;
      started = true;
      plain = false;
      continue;
    }
    if (ch === "\\" && next !== "") {
      token += next;
      index += 1;
      started = true;
      plain = false;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      endToken();
      continue;
    }
    if (SEPARATORS.has(ch) || (ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (!endStage() && piped) return null;
      piped = false;
      if (ch === "&" || ch === "|") index += 1;
      continue;
    }
    if (ch === "|") {
      if (!endStage()) return null;
      piped = true;
      if (next === "&") index += 1;
      continue;
    }
    if (ch === ">" || ch === "<" || (ch === "&" && next === ">")) {
      if (started && plain && /^\d+$/.test(token)) {
        token = "";
        started = false;
      } else endToken();
      const end = safeRedirect(command, index);
      if (end === null) return null;
      index = end;
      continue;
    }
    if (ch === "&") {
      if (!endStage() && piped) return null;
      piped = false;
      continue;
    }
    if (EXPANDING.has(ch)) expands = true;
    token += ch;
    started = true;
  }
  if (quoting !== null) return null;
  if (!endStage() && piped) return null;
  return stages;
}

function safeRedirect(command: string, start: number): number | null {
  let index = start;
  let duplicate = false;
  if (command.charAt(index) === "&") index += 1;
  const operator = command.charAt(index);
  index += 1;
  if (operator === ">" && command.charAt(index) === ">") index += 1;
  else if (operator === ">" && command.charAt(index) === "&" && command.charAt(start) !== "&") {
    duplicate = true;
    index += 1;
  }
  while (command.charAt(index) === " " || command.charAt(index) === "\t") index += 1;
  let target = "";
  while (index < command.length && !WORD_END.has(command.charAt(index))) {
    target += command.charAt(index);
    index += 1;
  }
  const safe = duplicate ? /^(\d+|-)$/.test(target) : target === DISCARD;
  return safe ? index - 1 : null;
}
