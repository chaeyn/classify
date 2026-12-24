import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { commandSegments } from "./segments.js";

export function classifyCommand(
  command: string,
  _botFolder: string,
  _cwd: string,
): { readonly effect: "command" | "send"; readonly alwaysAsk: boolean } {
  if (isSend(command)) return { effect: "send", alwaysAsk: false };
  return { effect: "command", alwaysAsk: false };
}

export function commandReferencesFile(command: string, cwd: string, file: string): boolean {
  const target = resolve(file);
  const realTarget = existingRealPath(target);
  for (const argv of commandSegments(command)) {
    for (const arg of argv) {
      const resolved = resolve(cwd, arg);
      if (resolved === target) return true;
      if (realTarget === null) continue;
      try {
        if (realpathSync(resolved) === realTarget) return true;
      } catch {} // oxlint-disable-line no-empty
    }
  }
  return false;
}

function existingRealPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isSend(command: string): boolean {
  return commandSegments(command).some((argv) => segmentSends(argv));
}

function segmentSends(argv: readonly string[]): boolean {
  if (argv.some((token) => MAIL_SEND_COMMANDS.has(basename(token)))) return true;
  const script = argv.some((token) => basename(token) === "send.mjs");
  if (script && argv.includes("--draft-json") && !argv.includes("--preview")) return true;
  if (gwscliSends(argv)) return true;
  if (argv.some((token) => token.includes("no-send"))) return false;
  return hasLaterSend(argv);
}

const MAIL_SEND_COMMANDS: ReadonlySet<string> = new Set(["mail-send", "maru-mail-send"]);

const GWSCLI_SENDS: ReadonlySet<string> = new Set([
  "gmail send_message",
  "gmail reply",
  "gmail forward",
  "calendar respond_to_event",
]);

function gwscliSends(argv: readonly string[]): boolean {
  const start = argv.findIndex((token) => basename(token) === "gwscli");
  if (start < 0) return false;
  const words = argv.slice(start + 1).filter((token) => !token.startsWith("-"));
  return GWSCLI_SENDS.has(words.slice(0, 2).join(" "));
}

function hasLaterSend(argv: readonly string[]): boolean {
  const start = argv.findIndex((token) => basename(token) === "gog");
  if (start < 0) return false;
  for (let index = start + 1; index < argv.length; index += 1) {
    if (argv[index] === "send") return true;
  }
  return false;
}


