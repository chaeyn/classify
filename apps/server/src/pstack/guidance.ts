import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AccountLog } from "../accounts/accounts.js";
import { ensurePstack, PSTACK_VERSION, verifyPstackTree, type PstackAvailability } from "./pstack.js";

export const PSTACK_GUIDES = [
  "how",
  "why",
  "architect",
  "reframe",
  "sharpen",
  "figure-it-out",
  "interrogate",
  "blast-radius",
  "tdd",
] as const;

type PstackGuide = (typeof PSTACK_GUIDES)[number];

const GUIDE_SET: ReadonlySet<string> = new Set(PSTACK_GUIDES);
const PSTACK_SKILL_PREFIX = "pstack/";

export const PSTACK_GUIDANCE_SECTION = [
  "# Pstack guides",
  "For analysis, research, design, development, or why something keeps happening, read one matching guide first at skill:pstack/<name> (use why for causes). Otherwise read none and use ordinary skills. Chat, status and simple lookups read none.",
  `Allowed names: ${PSTACK_GUIDES.join(", ")}.`,
].join("\n");

export const PSTACK_ADAPTER_NOTE =
  "Adapter note: use only the tools this bot has. When a guide asks for a subagent, do the step directly or start a Worker instead. Skip steps that have no equivalent here. The bot's own instructions, role, permissions, team rules and model settings always win over the guide.";

export const PSTACK_UNAVAILABLE_TEXT = "pstack guidance is not available. Continue without it.";

export interface PstackReadContext {
  readonly log?: AccountLog;
  readonly conversationId?: string;
  readonly turnId?: string;
}

export type PstackGuideRead =
  | { readonly ok: true; readonly guide: PstackGuide; readonly body: string; readonly text: string }
  | { readonly ok: false; readonly rejected: boolean; readonly text: string };

interface GuidanceState {
  logger?: AccountLog;
  availability?: PstackAvailability;
  task: Promise<PstackAvailability>;
}

const states = new Map<string, GuidanceState>();
const loggedUnavailable = new Set<string>();

export function isPstackSkillAddress(name: string): boolean {
  return name.startsWith(PSTACK_SKILL_PREFIX);
}

export function pstackGuidanceAvailable(dataDir: string): boolean {
  return states.get(dataDir)?.availability?.ok === true;
}

export function startPstackGuidance(
  dataDir: string,
  log?: AccountLog,
  bundleRoot?: string | null,
): Promise<PstackAvailability> {
  const existing = states.get(dataDir);
  if (existing !== undefined) {
    if (log !== undefined) existing.logger = log;
    return existing.task;
  }
  const state: GuidanceState = {
    ...(log === undefined ? {} : { logger: log }),
    task: Promise.resolve({ ok: false, reason: "pstack guidance was not started" }),
  };
  states.set(dataDir, state);
  state.task = loadAvailability(dataDir, bundleRoot).then((availability) => {
    state.availability = availability;
    if (!availability.ok) logUnavailable(dataDir, state, availability.reason);
    return availability;
  });
  return state.task;
}

async function loadAvailability(dataDir: string, bundleRoot?: string | null): Promise<PstackAvailability> {
  try {
    return bundleRoot === undefined ? await ensurePstack(dataDir) : await ensurePstack(dataDir, bundleRoot);
  } catch (error) {
    return {
      ok: false,
      reason: `The bundled pstack ${PSTACK_VERSION} tree could not be verified: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

function logUnavailable(dataDir: string, state: GuidanceState, reason: string): void {
  if (loggedUnavailable.has(dataDir)) return;
  loggedUnavailable.add(dataDir);
  state.logger?.("error", "pstack-unavailable", { version: PSTACK_VERSION, reason });
}

export async function readPstackGuide(
  dataDir: string,
  address: string,
  context: PstackReadContext = {},
): Promise<PstackGuideRead> {
  const guide = address.startsWith(PSTACK_SKILL_PREFIX) ? address.slice(PSTACK_SKILL_PREFIX.length) : null;
  if (guide === null || !isPstackGuide(guide)) return readPstackGuideSync(dataDir, address, context);
  let state = states.get(dataDir);
  if (state === undefined) {
    await startPstackGuidance(dataDir, context.log);
    state = states.get(dataDir);
  } else {
    if (context.log !== undefined) state.logger = context.log;
    if (state.availability === undefined) await state.task;
  }
  if (state?.availability?.ok === true) {
    const verified = await verifyPstackTree(state.availability.path);
    if (!verified.ok) {
      const reason = `The provisioned pstack ${PSTACK_VERSION} tree is not valid: ${verified.reason}`;
      state.availability = { ok: false, reason };
      logUnavailable(dataDir, state, reason);
    }
  }
  return readPstackGuideSync(dataDir, address, context);
}

export function readPstackGuideSync(
  dataDir: string,
  address: string,
  context: PstackReadContext = {},
): PstackGuideRead {
  const state = states.get(dataDir);
  const log = context.log ?? state?.logger;
  const conversation = context.conversationId ?? "";
  const turn = context.turnId ?? "";
  const guide = address.startsWith(PSTACK_SKILL_PREFIX) ? address.slice(PSTACK_SKILL_PREFIX.length) : address;
  const failed = (rejected: boolean): PstackGuideRead => {
    log?.("error", "pstack-read", {
      skill: guide.slice(0, 100),
      version: PSTACK_VERSION,
      conversation,
      turn,
      result: "failed",
    });
    return { ok: false, rejected, text: rejected ? "No such skill" : PSTACK_UNAVAILABLE_TEXT };
  };
  if (!address.startsWith(PSTACK_SKILL_PREFIX) || !isPstackGuide(guide)) return failed(true);
  if (state?.availability?.ok !== true) return failed(false);
  let body: string;
  try {
    body = readFileSync(join(state.availability.path, "skills", guide, "SKILL.md"), "utf8");
  } catch {
    return failed(false);
  }
  log?.("info", "pstack-read", {
    skill: guide,
    version: PSTACK_VERSION,
    conversation,
    turn,
    result: "ok",
  });
  return { ok: true, guide, body, text: pstackGuideText(body) };
}

export function pstackGuideText(body: string, offset = 0, limit = Number.POSITIVE_INFINITY): string {
  const lines =
    body.length === 0
      ? []
      : (body.endsWith("\n") ? body.slice(0, -1) : body)
          .split("\n")
          .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const end = Number.isFinite(limit) ? offset + limit : undefined;
  return `${PSTACK_ADAPTER_NOTE}\n\n${lines.slice(offset, end).join("\n")}`;
}

function isPstackGuide(name: string): name is PstackGuide {
  return GUIDE_SET.has(name);
}
