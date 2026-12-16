import type { HandoffChoice } from "@chaeyn/maru-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import { benchMark } from "../bench-marks.js";
import type { LoopHost } from "../loop/engine.js";
import { meteredStream } from "../usage/model-usage.js";
import { SELF } from "./route-state.js";

const ROUTE_TIMEOUT_MS = 4000;
const ROUTE_MAX_TOKENS = 600;
const ROSTER_LIMIT = 30;
const REASON_LIMIT = 200;
const TOPIC_LIMIT = 60;

export interface RosterBot {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
}

export interface PastChoice {
  readonly topic: string;
  readonly target: string;
  readonly choice: string;
}

interface RouteInput {
  readonly conversation: string;
  readonly text: string;
  readonly current: RosterBot;
  readonly others: readonly RosterBot[];
  readonly choices: readonly PastChoice[];
  readonly target: { readonly account: string; readonly model: string; readonly effort: string | null };
}

export interface RoutePartVerdict {
  readonly target: string;
  readonly text: string;
  readonly topic: string;
  readonly reason: string;
}

export type Route =
  | { readonly kind: "keep" }
  | {
      readonly kind: "split";
      readonly parts: readonly RoutePartVerdict[];
      readonly recommend?: HandoffChoice;
      readonly confident?: boolean;
    };

const KEEP: Route = { kind: "keep" };

const ROUTE_SYSTEM = [
  "You decide whether a person's message to one bot belongs to another bot.",
  "Each bot has a scope. Keep the message with the current bot unless a part of it is clearly outside the current bot's scope and inside another bot's scope.",
  "Answer with JSON only.",
  'To keep it: {"route":"keep"}',
  'To hand parts over: {"route":"split","parts":[{"bot":"<bot id, or self for the current bot>","text":"<the exact text of this part, copied from the message>","topic":"<a few words, at most 60 characters>","reason":"<one short line>"}],"recommend":"hand or keep","confidence":"high or low"}',
  "recommend is what you advise when the person does not answer: hand to hand the other bots' parts over, keep to leave the whole message with the current bot. Use confidence low when you are unsure.",
  "In a split, each part's text is copied exactly from the message, the parts follow the message order, and together they cover the whole message.",
  "Earlier choices of the person show what they wanted before: handed means they agreed, kept and undone mean the message should have stayed.",
].join("\n");

export async function checkRoute(
  host: LoopHost,
  input: RouteInput,
  timeoutMs = ROUTE_TIMEOUT_MS,
  onReady?: () => void,
): Promise<Route> {
  benchMark("route.start");
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  timer.unref();
  try {
    const load = host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now: host.now() }));
    const loaded = await load(host.db, host.secrets, input.target.account);
    benchMark("route.load");
    onReady?.();
    let answer = "";
    for await (const event of meteredStream(
      { db: host.db, now: host.now, kind: "routing", bot: input.current.id, conversation: input.conversation },
      loaded,
      {
        model: input.target.model,
        system: ROUTE_SYSTEM,
        messages: [{ role: "user", text: routePrompt(input) }],
        maxTokens: ROUTE_MAX_TOKENS,
        cacheTtl: "5m",
        signal: controller.signal,
        ...(input.target.effort === null || input.target.effort.length === 0 ? {} : { effort: input.target.effort }),
      },
      { fetch: host.fetch },
    )) {
      if (controller.signal.aborted) return KEEP;
      if (event.type === "text") answer += event.text;
      if (event.type === "text_taken") answer = "";
      if (event.type === "done" && event.stop !== "end" && event.stop !== "max_tokens") return KEEP;
    }
    benchMark("route.done");
    if (controller.signal.aborted) return KEEP;
    return parseRoute(answer, input.text, new Set(input.others.map((bot) => bot.id)));
  } catch {
    return KEEP;
  } finally {
    clearTimeout(timer);
    benchMark("route.end");
    onReady?.();
  }
}

function routePrompt(input: RouteInput): string {
  const others = input.others.slice(0, ROSTER_LIMIT).map((bot) => `- ${bot.name} (id ${bot.id})\n${indent(bot.scope)}`);
  const choices = input.choices.map((choice) => `- ${choice.topic} → ${choice.target}: ${choice.choice}`);
  return [
    `Current bot: ${input.current.name} (id ${input.current.id})`,
    indent(input.current.scope),
    "",
    "Other bots:",
    ...others,
    ...(choices.length === 0 ? [] : ["", "Earlier choices of the person, newest first:", ...choices]),
    "",
    "Message:",
    input.text,
  ].join("\n");
}

export function parseRoute(answer: string, message: string, live: ReadonlySet<string>): Route {
  const raw = firstObject(answer);
  if (raw === null || raw["route"] !== "split" || !Array.isArray(raw["parts"])) return KEEP;
  const parts: RoutePartVerdict[] = [];
  for (const item of raw["parts"]) {
    const part = verdictPart(item, live);
    if (part === null) return KEEP;
    parts.push(part);
  }
  if (!parts.some((part) => part.target !== SELF)) return KEEP;
  const ordered = placeParts(message, parts);
  if (ordered === null) return KEEP;
  return {
    kind: "split",
    parts: mergeSelf(ordered),
    recommend: raw["recommend"] === "keep" ? "keep" : "hand",
    confident: raw["confidence"] !== "low",
  };
}

function verdictPart(value: unknown, live: ReadonlySet<string>): RoutePartVerdict | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { bot, text, topic, reason } = record;
  if (typeof bot !== "string" || typeof text !== "string" || typeof topic !== "string") return null;
  const target = bot.trim();
  if (target !== SELF && !live.has(target)) return null;
  const body = text.trim();
  const named = oneLine(topic).slice(0, TOPIC_LIMIT);
  if (body.length === 0 || named.length === 0) return null;
  return { target, text: body, topic: named, reason: oneLine(typeof reason === "string" ? reason : "").slice(0, REASON_LIMIT) };
}

function placeParts(message: string, parts: readonly RoutePartVerdict[]): RoutePartVerdict[] | null {
  const placed: { at: number; part: RoutePartVerdict }[] = [];
  let rest = message;
  for (const part of parts) {
    const at = rest.indexOf(part.text);
    if (at < 0) return null;
    placed.push({ at: message.indexOf(part.text), part });
    rest = `${rest.slice(0, at)}${" ".repeat(part.text.length)}${rest.slice(at + part.text.length)}`;
  }
  if (!/^[\s\p{P}]*$/u.test(rest)) return null;
  return placed.sort((left, right) => left.at - right.at).map((item) => item.part);
}

function mergeSelf(parts: readonly RoutePartVerdict[]): RoutePartVerdict[] {
  const merged: RoutePartVerdict[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last !== undefined && last.target === part.target) {
      merged[merged.length - 1] = { ...last, text: `${last.text}\n${part.text}` };
    } else {
      merged.push(part);
    }
  }
  return merged;
}

function firstObject(answer: string): Record<string, unknown> | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(answer.slice(start, end + 1));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function indent(value: string): string {
  return value
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}
