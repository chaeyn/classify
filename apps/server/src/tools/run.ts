import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, open, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isPlainObject } from "@chaeyn/classify-protocol";
import type { DraftSubject } from "../approvals/draft.js";
import type { EditableCall } from "../approvals/edit.js";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import type { AccountLog } from "../accounts/accounts.js";
import { readBot } from "../bots/bots.js";
import { FACTS_CAP, factsOverCapMessage } from "../bots/budget.js";
import { DIRECTORY_MODE, FILE_MODE, ensureScratchDir, scratchName } from "../daemon/paths.js";
import { errorCode } from "../daemon/errors.js";
import { listStoredMessages } from "../conversations/messages.js";
import { text, textOrNull } from "../db/rows.js";
import { callConnection, type McpClient } from "../connectors/connectors.js";
import { driveApprovalNote, driveCallEffect, driveFileOf, driveItemOf, DRIVE_FOLDER, type DriveItem } from "../connectors/drive-sharing.js";
import { runnerIs, setToolRunner, type StoredToolCall, type ToolOutcome, type ToolPreviewOutcome } from "../loop/engine.js";
import { RESULT_PATH, resultPart } from "../loop/sent-result.js";
import type { FetchLike, ModelRequest } from "../providers/types.js";
import { classifyCommand, commandReferencesFile } from "../permissions/command.js";
import { runsFree } from "../permissions/free-command.js";
import { approvalBinding } from "../permissions/canonical.js";
import { decide, type DecideRequest, type Decision } from "../permissions/decide.js";
import { findPreview, previewBindingFor, previewPlanMatches, type PreviewMatch } from "../approvals/previews.js";
import { displayTokenArguments, hasTokenArgument, withoutTokenArguments } from "./token-args.js";
import { parseReview, reviewRequest, reviewRequired, type ReviewVerdict } from "../permissions/review.js";
import { desktopCallEffect } from "../desktop/effects.js";
import { NOTES_CONNECTOR, notesCallEffect } from "../vault/effects.js";
import { iphoneCallEffect } from "../iphone/tools.js";
import { IPHONE_CONNECTOR } from "../iphone/route.js";
import { macCallEffect } from "../computer/tools.js";
import { MAC_CONNECTOR } from "../computer/route.js";
import { moveApprovalNote } from "../vault/tools.js";
import type { Vault } from "../vault/vault.js";
import { effectFor, isPublishShareInvite, ruleEffect } from "../permissions/effect.js";
import { readResolvedMode } from "../permissions/mode.js";
import { botFolder, contained } from "../permissions/paths.js";
import { CREDENTIALS_DIRECTORY_ENV } from "../secrets/names.js";
import { SECRETS_FILENAME, type SecretStore } from "../secrets/store.js";
import type { ConnectIntent } from "../connectors/card.js";
import { connectorToolName, inspectConnectorCall, runConnectorTool, type ConnectorPreview, type InspectedCall } from "./connector.js";
import type { Hub } from "../protocol/hub.js";
import { isPstackSkillAddress, pstackGuideText, readPstackGuide } from "../pstack/guidance.js";
import { skillUseNote } from "../skills/obsidian.js";
import { listSkills, readSkill } from "../skills/skills.js";
import { IMAGE_LIMIT_BYTES, imageContent, imageMediaType, imagePayload, sizeText, tooLargeText } from "./image-file.js";
import { searchHistory } from "./history.js";
import { historyConversation, isQuickConversation, QUICK_REFUSAL, quickToolRefused } from "../quick/context.js";
import { redactStoredText } from "./redact.js";
import { ShellOutput } from "./shell-output.js";
import { runWebSearch } from "../websearch/search.js";

const TEXT_LIMIT = 40_000;
const SUMMARY_LIMIT = 200;
const DIRECTORY_CAP = 200;
const READ_LIMIT = 2_000;
const SEARCH_CAP = 50;
const TRUNCATED = "\n[truncated]";

export interface ToolEnvironment {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly hub?: Hub;
  readonly now?: () => Date;
  readonly secrets?: SecretStore;
  readonly mcp?: McpClient;
  readonly fetch?: FetchLike;
  readonly vault?: () => Promise<Vault>;
  readonly log?: AccountLog;
}

type Action =
  | { readonly kind: "read"; readonly path: string; readonly offset: number; readonly limit: number }
  | { readonly kind: "write"; readonly path: string; readonly content: string }
  | { readonly kind: "edit"; readonly path: string; readonly old: string; readonly replacement: string }
  | { readonly kind: "search"; readonly path: string; readonly query: string }
  | { readonly kind: "shell"; readonly command: string }
  | { readonly kind: "history"; readonly query: string; readonly limit: number };

export type ToolAssessment =
  | { readonly kind: "stored" }
  | {
      readonly kind: "ruled";
      readonly decision: Decision;
      readonly tool: string;
      readonly summary: string;
      readonly detail: string;
      readonly binding?: string;
      readonly draft?: DraftSubject;
      readonly previewId?: string;
      readonly edit?: EditableCall;
    };

type Classified =
  | { readonly kind: "stored"; readonly outcome: ToolOutcome }
  | { readonly kind: "web"; readonly args: Record<string, unknown> }
  | {
      readonly kind: "connector";
      readonly name: "connector_search" | "connector_call";
      readonly args: Record<string, unknown>;
      readonly decision: Decision | null;
      readonly summary: string;
      readonly detail: string;
      readonly binding: string | null;
      readonly draft: DraftSubject | null;
      readonly edit: EditableCall | null;
      readonly address: string;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly preview: PreviewMatch | null;
      readonly previewBinding: string;
    }
  | {
      readonly kind: "ruled";
      readonly decision: Decision;
      readonly action: Action;
      readonly folder: string;
      readonly summary: string;
      readonly detail: string;
    };

let installedRunner: ((call: StoredToolCall) => Promise<ToolOutcome>) | null = null;
let installedEnv: ToolEnvironment | null = null;

export function installToolRunner(
  env: ToolEnvironment,
): (call: StoredToolCall) => Promise<ToolOutcome> {
  installedEnv = env;
  const runner = (call: StoredToolCall) => runTool(env, call);
  installedRunner = runner;
  return setToolRunner(runner);
}

export async function assessInstalled(call: StoredToolCall): Promise<ToolAssessment | null> {
  const env = installedEnv;
  if (installedRunner === null || env === null || !runnerIs(installedRunner)) return null;
  const classified = await classify(env, call);
  if (classified.kind === "stored" || classified.kind === "web") return { kind: "stored" };
  if (classified.kind === "connector") {
    if (classified.decision === null) return { kind: "stored" };
    const tool = call.name.length > 0 ? call.name.slice(0, 200) : "connector_call";
    const ruled = {
      kind: "ruled" as const,
      decision: classified.decision,
      tool,
      summary: classified.summary,
      detail: classified.detail,
    };
    const withPreview = classified.preview === null ? ruled : { ...ruled, previewId: classified.preview.id };
    if (classified.decision !== "ask" || classified.binding === null) return withPreview;
    rememberBinding(env.db, call.messageId, classified.binding);
    return {
      ...withPreview,
      binding: classified.binding,
      ...(classified.draft === null ? {} : { draft: classified.draft }),
      ...(classified.edit === null ? {} : { edit: classified.edit }),
    };
  }
  const tool = call.name.length > 0 ? call.name.slice(0, 200) : "tool";
  return {
    kind: "ruled",
    decision: classified.decision,
    tool,
    summary: classified.summary,
    detail: classified.detail,
  };
}

type ShellConnectorAssessment =
  | { readonly kind: "refused"; readonly outcome: ToolOutcome }
  | (Extract<ToolAssessment, { kind: "ruled" }> & { readonly binding: string });

export async function assessShellConnectorCall(call: StoredToolCall): Promise<ShellConnectorAssessment | null> {
  const env = installedEnv;
  if (env === null) return null;
  const args = parseArguments(call.arguments);
  if (args === null) return { kind: "refused", outcome: outcome("failed", "The arguments are not valid.", "The arguments are not valid.") };
  const classified = await classifyConnectorCall(env, call, args);
  if (classified.kind === "stored") return { kind: "refused", outcome: classified.outcome };
  if (classified.kind !== "connector" || classified.decision === null || classified.binding === null) {
    return { kind: "refused", outcome: outcome("failed", "The arguments are not valid.", "The arguments are not valid.") };
  }
  return {
    kind: "ruled",
    decision: classified.decision,
    tool: "connector_call",
    summary: classified.summary,
    detail: classified.detail,
    binding: classified.binding,
    ...(classified.draft === null ? {} : { draft: classified.draft }),
    ...(classified.edit === null ? {} : { edit: classified.edit }),
    ...(classified.preview === null ? {} : { previewId: classified.preview.id }),
  };
}

function previewOutcome(
  source: { readonly address: string; readonly tool: string; readonly arguments: Record<string, unknown> },
  preview: ConnectorPreview,
  matchedPreviewId: string | null,
): ToolPreviewOutcome {
  return {
    address: source.address,
    tool: source.tool,
    arguments: source.arguments,
    plan: preview.plan,
    binding: previewBindingFor(source.address, source.tool, source.arguments),
    planMatches: previewPlanMatches(preview.plan, withoutTokenArguments(source.arguments)),
    matchedPreviewId,
  };
}

export async function runShellConnectorCall(call: StoredToolCall): Promise<ToolOutcome> {
  const env = installedEnv;
  const args = parseArguments(call.arguments);
  if (env === null || args === null) return outcome("failed", "The tool failed.", "The tool failed.");
  try {
    const result = await runConnectorTool(
      env,
      "connector_call",
      args,
      botFolder(env.dataDir, call.botId),
      { botId: call.botId, name: readBot(env.db, call.botId)?.name, turnId: call.turnId, step: call.messageId, signal: call.signal },
      call.conversationId,
    );
    const { preview, ...base } = result;
    if (preview === undefined) return base;
    const inspected = inspectConnectorCall(env.db, args);
    if (!inspected.ok) return base;
    const matched = hasTokenArgument(inspected.arguments)
      ? findPreview(env.db, {
          conversationId: call.conversationId,
          address: inspected.address,
          tool: inspected.tool.name,
          binding: previewBindingFor(inspected.address, inspected.tool.name, inspected.arguments),
          now: new Date().toISOString(),
        })
      : null;
    return {
      ...base,
      preview: previewOutcome(
        { address: inspected.address, tool: inspected.tool.name, arguments: inspected.arguments },
        preview,
        matched?.id ?? null,
      ),
    };
  } catch (error) {
    const message = error instanceof Error && error.message.trim().length > 0 ? error.message : "The tool failed.";
    return outcome("failed", message, message);
  }
}

export async function runTool(env: ToolEnvironment, call: StoredToolCall): Promise<ToolOutcome> {
  if (isAborted(call.signal)) return stopped();
  try {
    return await runCall(env, call);
  } catch (error) {
    if (isAborted(call.signal)) return stopped();
    const message = error instanceof Error && error.message.trim().length > 0 ? error.message : "The tool failed.";
    return outcome("failed", message, message);
  }
}

async function runCall(env: ToolEnvironment, call: StoredToolCall): Promise<ToolOutcome> {
  const classified = await classify(env, call);
  if (classified.kind === "stored") return classified.outcome;
  if (classified.kind === "web") return runWebSearch(env, classified.args, call.signal);
  if (classified.kind === "connector") {
    if (classified.decision !== null) {
      const askWaived = call.granted === true && classified.decision === "ask";
      if (askWaived) {
        if (classified.binding === null || storedBinding(env.db, call.messageId) !== classified.binding) {
          return outcome("denied", "Not allowed", "This call is not allowed.");
        }
      } else {
        const refused = refusal(classified.decision);
        if (refused !== null) return refused;
      }
    }
    const result = await runConnectorTool(
      env,
      classified.name,
      classified.args,
      botFolder(env.dataDir, call.botId),
      { botId: call.botId, name: readBot(env.db, call.botId)?.name, turnId: call.turnId, step: call.messageId, signal: call.signal },
      call.conversationId,
    );
    const done = outcome(result.status, result.summary, result.text, result.connect);
    const withContent = result.content === undefined ? done : { ...done, content: result.content };
    if (result.preview === undefined) return withContent;
    return { ...withContent, preview: previewOutcome(classified, result.preview, classified.preview?.id ?? null) };
  }
  const askWaived = call.granted === true && classified.decision === "ask";
  if (!askWaived) {
    const refused = refusal(classified.decision);
    if (refused !== null) return refused;
  }
  if (classified.action.kind === "read" && isSkillPath(classified.action.path)) {
    return await readSkillTool(env, call, classified.action.path.slice("skill:".length), classified.action.offset, classified.action.limit);
  }
  const resultId = classified.action.kind === "read" ? RESULT_PATH.exec(classified.action.path)?.[1] : undefined;
  if (classified.action.kind === "read" && resultId !== undefined) {
    return readResultTool(env.db, call, resultId, classified.action.offset, classified.action.limit);
  }
  return perform(
    classified.folder,
    resolve(env.dataDir, SECRETS_FILENAME),
    classified.action,
    call.signal,
    env,
    call.botId,
    call.turnId,
    call.conversationId,
  );
}

async function classify(env: ToolEnvironment, call: StoredToolCall): Promise<Classified> {
  const stored = storedOutcome(env.db, call.messageId);
  if (stored === "missing") return storedOutcomeOf(outcome("failed", "The step is not stored.", "The step is not stored."));
  if (stored !== "run") return storedOutcomeOf(stored);

  const args = parseArguments(call.arguments);
  if (args === null) return storedOutcomeOf(outcome("failed", "The arguments are not valid.", "The arguments are not valid."));
  const connector = connectorToolName(call.name);
  if (isQuickConversation(env.db, call.conversationId) && quickToolRefused(connector ?? call.name, args)) {
    return storedOutcomeOf(quickRefusal());
  }
  if (connector === "connector_search") {
    return {
      kind: "connector",
      name: connector,
      args,
      decision: null,
      summary: "",
      detail: "",
      binding: null,
      draft: null,
      edit: null,
      address: "",
      tool: "",
      arguments: {},
      preview: null,
      previewBinding: "",
    };
  }
  if (connector === "connector_call") return classifyConnectorCall(env, call, args);
  if (call.name === "web_search") return { kind: "web", args };
  const parsed = parseAction(call.name, args);
  if (!parsed.ok) return storedOutcomeOf(outcome("failed", parsed.message, parsed.message));

  const bot = readBot(env.db, call.botId);
  if (bot === null) return storedOutcomeOf(outcome("failed", "The bot is not stored.", "The bot is not stored."));
  const folder = botFolder(env.dataDir, call.botId);
  if (parsed.action.kind === "write" || parsed.action.kind === "shell") await ensureBotFolder(folder);

  const secrets = resolve(env.dataDir, SECRETS_FILENAME);
  const secret = touchesSecrets(secrets, folder, parsed.action);
  const decision = secret
    ? "deny"
    : parsed.action.kind === "shell" && runsFree(parsed.action.command, { cwd: folder, home: homedir(), secrets })
      ? "allow"
      : decide(readResolvedMode(env.db, call.conversationId), requestFor(parsed.action, folder), {
          allowlist: bot.allowlist,
          orchestrator: bot.orchestrator,
        });
  const described = describe(parsed.action);
  return { kind: "ruled", decision, action: parsed.action, folder, summary: described.summary, detail: described.detail };
}

async function classifyConnectorCall(env: ToolEnvironment, call: StoredToolCall, args: Record<string, unknown>): Promise<Classified> {
  const inspected = inspectConnectorCall(env.db, args);
  if (!inspected.ok) return storedOutcomeOf(outcome("failed", inspected.message, inspected.message, inspected.connect));
  const bot = readBot(env.db, call.botId);
  if (bot === null) return storedOutcomeOf(outcome("failed", "The bot is not stored.", "The bot is not stored."));
  const storedEffect = effectFor({
    name: inspected.tool.name,
    userEffect: ruleEffect(inspected.connector.toolRules, inspected.tool.name),
    pluginEffect: null,
    trustReadOnly: inspected.connector.trustReadOnly,
    readOnlyHint: inspected.tool.readOnlyHint === true,
    destructiveHint: inspected.tool.destructiveHint === true,
  });
  const outbound =
    inspected.connector.id === "desktop"
      ? desktopCallEffect(inspected.tool.name, inspected.arguments)
      : inspected.connector.id === NOTES_CONNECTOR
        ? notesCallEffect(inspected.tool.name)
        : inspected.connector.id === IPHONE_CONNECTOR
          ? iphoneCallEffect(inspected.tool.name, inspected.arguments)
          : inspected.connector.id === MAC_CONNECTOR
            ? macCallEffect(inspected.tool.name, inspected.arguments)
            : driveCallEffect(inspected.tool.name, inspected.arguments);
  const effect = outbound ?? storedEffect;
  if (effect !== "read" && isQuickConversation(env.db, call.conversationId)) return storedOutcomeOf(quickRefusal());
  const mode = readResolvedMode(env.db, call.conversationId);
  const reviewed = reviewRequired(effect, inspected.tool.name) ? await connectorReview(env, call, inspected) : null;
  const rule = inspected.connector.toolRules.find((item) => item.name === inspected.tool.name);
  const twoStep = rule?.twoStep === true;
  const tokenPresent = hasTokenArgument(inspected.arguments);
  const previewBinding = previewBindingFor(inspected.address, inspected.tool.name, inspected.arguments);
  const preview =
    tokenPresent
      ? findPreview(env.db, {
          conversationId: call.conversationId,
          address: inspected.address,
          tool: inspected.tool.name,
          binding: previewBinding,
          now: new Date().toISOString(),
        })
      : null;
  const baseDecision = decide(
    mode,
    {
      tool: "connector_call",
      effect,
      contained: false,
      command: null,
      alwaysAsk: false,
      settingsChange: false,
      review: reviewed === null ? null : reviewed.verdict,
      connector: {
        connectorId: inspected.connector.id,
        tool: inspected.tool.name,
        address: inspected.address,
        arguments: inspected.arguments,
      },
    },
    { allowlist: bot.allowlist, orchestrator: bot.orchestrator },
  );
  const decision: Decision =
    baseDecision === "ask" && twoStep && !tokenPresent
      ? "allow"
      : baseDecision === "ask" && preview !== null && preview.approvedAt !== null && preview.planMatches
        ? "allow"
        : baseDecision;
  const detail = JSON.stringify(displayTokenArguments(inspected.arguments));
  const binding = approvalBinding({
    address: inspected.address,
    tool: inspected.tool.name,
    arguments: inspected.arguments,
  });
  const note =
    decision !== "ask"
      ? null
      : inspected.connector.id === NOTES_CONNECTOR
        ? await notesApprovalNote(env, inspected.tool.name, inspected.arguments)
        : await driveNote(env, inspected);
  const line = note === null ? `${inspected.address} ${inspected.tool.name}` : `${inspected.address} ${inspected.tool.name}. ${note}`;
  const summary = reviewed === null ? line : `${reviewed.reason} ${line}`.trim();
  const shownArguments = displayTokenArguments(inspected.arguments);
  const mapping = rule?.draft ?? null;
  const draft =
    effect === "send" && decision === "ask" && !(mapping === null && isPublishShareInvite(inspected.tool.name))
      ? { address: inspected.address, arguments: shownArguments, mapping }
      : null;
  const edit: EditableCall | null =
    draft === null
      ? null
      : {
          address: inspected.address,
          tool: inspected.tool.name,
          arguments: inspected.arguments,
          mapping,
          plan: preview?.plan ?? null,
        };
  return {
    kind: "connector",
    name: "connector_call",
    args,
    decision,
    summary: summary.slice(0, 500),
    detail: detail.length <= 4000 ? detail : detail.slice(0, 4000),
    binding,
    draft,
    edit,
    address: inspected.address,
    tool: inspected.tool.name,
    arguments: inspected.arguments,
    preview,
    previewBinding,
  };
}

async function driveNote(env: ToolEnvironment, inspected: Extract<InspectedCall, { ok: true }>): Promise<string | null> {
  const fileId = driveFileOf(inspected.tool.name, inspected.arguments);
  if (fileId === null) return null;
  return driveApprovalNote(inspected.tool.name, inspected.arguments, inspected.connection.account ?? null, await driveItem(env, inspected, fileId));
}

async function driveItem(env: ToolEnvironment, inspected: Extract<InspectedCall, { ok: true }>, fileId: string): Promise<DriveItem | null> {
  if (env.secrets === undefined || env.mcp === undefined || fileId.length === 0) return null;
  const { secrets, mcp } = env;
  const read = async (tool: string, args: Record<string, unknown>): Promise<unknown> => {
    try {
      const outcome = await callConnection(env.db, secrets, mcp, inspected.connection.id, tool, args, new Date().toISOString(), env.fetch);
      return outcome.ok ? resultJson(outcome.result) : null;
    } catch {
      return null;
    }
  };
  const file = await read("drive_get_file", { file_id: fileId });
  const folder = isPlainObject(file) && file["mimeType"] === DRIVE_FOLDER;
  const query = `'${fileId.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' in parents and trashed = false`;
  const children = folder ? await read("drive_search_files", { query, limit: 100 }) : null;
  return driveItemOf(file, children);
}

function resultJson(result: unknown): unknown {
  if (!isPlainObject(result) || result["isError"] === true || !Array.isArray(result["content"])) return null;
  const first: unknown = result["content"][0];
  if (!isPlainObject(first) || typeof first["text"] !== "string") return null;
  try {
    return JSON.parse(first["text"]) as unknown;
  } catch {
    return null;
  }
}

async function notesApprovalNote(env: ToolEnvironment, tool: string, args: Record<string, unknown>): Promise<string | null> {
  if (tool !== "move_document" || env.vault === undefined) return null;
  try {
    return await moveApprovalNote(await env.vault(), args);
  } catch {
    return null;
  }
}

async function connectorReview(
  env: ToolEnvironment,
  call: StoredToolCall,
  inspected: Extract<InspectedCall, { ok: true }>,
): Promise<ReviewVerdict> {
  const cached = readReview(env.db, call.messageId);
  if (cached !== null) return cached;
  const verdict = await askedReview(call, reviewRequest({
    history: reviewHistory(env.db, call.conversationId),
    routinePrompt: turnPrompt(env.db, call.turnId),
    call: {
      address: inspected.address,
      tool: inspected.tool.name,
      arguments: inspected.arguments,
    },
  }));
  writeReview(env.db, call.messageId, verdict);
  return verdict;
}

async function askedReview(call: StoredToolCall, request: ModelRequest): Promise<ReviewVerdict> {
  if (call.complete === undefined) return { verdict: "not-cleared", reason: "" };
  try {
    return parseReview(await call.complete(request));
  } catch {
    return { verdict: "not-cleared", reason: "" };
  }
}

function reviewHistory(db: ToolEnvironment["db"], conversationId: string): { kind: string; text: string }[] {
  return listStoredMessages(db, conversationId).map((row) => {
    if (row.message.kind !== "step") return { kind: row.message.kind, text: row.message.text };
    return { kind: "tool", text: row.step?.result ?? "" };
  });
}

function turnPrompt(db: ToolEnvironment["db"], turnId: string): string | null {
  const row = db.prepare("SELECT trigger, prompt FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) return null;
  const prompt = textOrNull(row, "prompt");
  if (text(row, "trigger") === "routine" || (prompt !== null && prompt.length > 0)) return prompt;
  return null;
}

function readReview(db: ToolEnvironment["db"], messageId: string): ReviewVerdict | null {
  const data = messageData(db, messageId);
  if (data === null) return null;
  const review = data["review"];
  if (typeof review !== "object" || review === null || Array.isArray(review)) return null;
  const record = review as Record<string, unknown>;
  const verdict = record["verdict"];
  const reason = record["reason"];
  if ((verdict !== "cleared" && verdict !== "not-cleared") || typeof reason !== "string") return null;
  return { verdict, reason };
}

function writeReview(db: ToolEnvironment["db"], messageId: string, verdict: ReviewVerdict): void {
  if (readReview(db, messageId) !== null) return;
  updateMessageData(db, messageId, (data) => {
    data["review"] = { verdict: verdict.verdict, reason: verdict.reason };
    return true;
  });
}

function storedOutcomeOf(result: ToolOutcome): Classified {
  return { kind: "stored", outcome: result };
}

function describe(action: Action): { readonly summary: string; readonly detail: string } {
  switch (action.kind) {
    case "shell": {
      const command = redactStoredText(action.command);
      const line = command.split("\n")[0] ?? "shell";
      return { summary: line.slice(0, 200) || "shell", detail: command.slice(0, 4000) };
    }
    case "read":
      return { summary: `Read ${action.path}`.slice(0, 200), detail: action.path };
    case "write":
      return { summary: `Write ${action.path}`.slice(0, 200), detail: action.path };
    case "edit":
      return { summary: `Edit ${action.path}`.slice(0, 200), detail: action.path };
    case "search":
      return { summary: `Search ${action.query}`.slice(0, 200), detail: action.query };
    case "history":
      return { summary: `History ${action.query}`.slice(0, 200), detail: action.query };
    default:
      return unreachable(action);
  }
}

function isSkillPath(path: string): boolean {
  return path.startsWith("skill:");
}

async function readSkillTool(
  env: ToolEnvironment,
  call: StoredToolCall,
  name: string,
  offset: number,
  limit: number,
): Promise<ToolOutcome> {
  if (name.length === 0) {
    const text = listSkills(env.dataDir)
      .map((skill) => `\`${skill.name}\`: ${skill.description.replace(/\s+/gu, " ").trim()}`)
      .join("\n");
    return outcome("done", text, text);
  }
  if (isPstackSkillAddress(name)) {
    const result = await readPstackGuide(env.dataDir, name, {
      ...(env.log === undefined ? {} : { log: env.log }),
      conversationId: call.conversationId,
      turnId: call.turnId,
    });
    if (!result.ok) {
      return result.rejected
        ? outcome("failed", "No such skill", "No such skill")
        : outcome("done", result.text, result.text);
    }
    const text = pstackGuideText(result.body, offset, limit);
    return outcome("done", text, text);
  }
  const body = readSkill(env.dataDir, name);
  if (body === null) return outcome("failed", "No such skill", "No such skill");
  const note = await skillUseNote(name);
  const lines = textLines(body).slice(offset, offset + limit).join("\n");
  const text = note === null ? lines : `${note}\n\n${lines}`;
  return outcome("done", text, text);
}

function readResultTool(db: DatabaseSync, call: StoredToolCall, id: string, offset: number, limit: number): ToolOutcome {
  const row = db
    .prepare("SELECT json_extract(data, '$.result') AS result FROM messages WHERE id = ? AND conversation_id = ? AND author_bot_id = ? AND kind = 'step'")
    .get(id, call.conversationId, call.botId);
  const result = row === undefined ? null : textOrNull(row, "result");
  if (result === null) return outcome("failed", "No such file", "No such file");
  const text = resultPart(result, offset, limit);
  return outcome("done", text, text);
}

function rememberBinding(db: DatabaseSync, messageId: string, binding: string): void {
  updateMessageData(db, messageId, (data) => {
    if (typeof data["binding"] === "string") return false;
    data["binding"] = binding;
    return true;
  });
}

function updateMessageData(
  db: DatabaseSync,
  messageId: string,
  change: (data: Record<string, unknown>) => boolean,
): void {
  const data = messageData(db, messageId);
  if (data === null) return;
  if (!change(data)) return;
  db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(data), messageId);
}

function storedBinding(db: DatabaseSync, messageId: string): string | null {
  const data = messageData(db, messageId);
  if (data === null) return null;
  const binding = data["binding"];
  return typeof binding === "string" ? binding : null;
}

function messageData(db: DatabaseSync, messageId: string): Record<string, unknown> | null {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) return null;
  const raw = textOrNull(row, "data");
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

function storedOutcome(db: DatabaseSync, messageId: string): ToolOutcome | "missing" | "run" {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(messageId);
  if (row === undefined) return "missing";
  const raw = textOrNull(row, "data");
  if (raw === null) return "run";
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return "missing";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "missing";
  const data = value as Record<string, unknown>;
  const result = data["result"];
  if (typeof result !== "string") return "run";
  const status = data["status"];
  const outcomeStatus = status === "done" || status === "failed" || status === "denied" ? status : "failed";
  const summary = typeof data["summary"] === "string" ? data["summary"] : result;
  return outcome(outcomeStatus, summary, result);
}

function parseArguments(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseAction(name: string, args: Record<string, unknown>): { ok: true; action: Action } | { ok: false; message: string } {
  switch (name) {
    case "read": {
      const path = stringField(args, "path", false);
      const offset = countField(args, "offset", 0);
      const limit = countField(args, "limit", READ_LIMIT);
      if (path === null || offset === null || limit === null) return invalid();
      return { ok: true, action: { kind: "read", path, offset, limit } };
    }
    case "write": {
      const path = stringField(args, "path", false);
      const content = stringField(args, "content", true);
      if (path === null || content === null) return invalid();
      return { ok: true, action: { kind: "write", path, content } };
    }
    case "edit": {
      const path = stringField(args, "path", false);
      const old = args["old"];
      const replacement = args["new"];
      if (path === null || typeof old !== "string" || typeof replacement !== "string") return invalid();
      if (old.length === 0) return { ok: false, message: "The old text is empty." };
      return { ok: true, action: { kind: "edit", path, old, replacement } };
    }
    case "search": {
      const query = args["query"];
      const path = optionalPath(args);
      if (typeof query !== "string" || path === null) return invalid();
      if (query.length === 0) return { ok: false, message: "The query is empty." };
      return { ok: true, action: { kind: "search", query, path } };
    }
    case "shell": {
      const command = stringField(args, "command", false);
      if (command === null) return invalid();
      return { ok: true, action: { kind: "shell", command } };
    }
    case "history": {
      const query = args["query"];
      const limit = historyLimit(args["limit"]);
      if (typeof query !== "string" || limit === null) return invalid();
      return { ok: true, action: { kind: "history", query, limit } };
    }
    default:
      return { ok: false, message: "Unknown tool." };
  }
}

function historyLimit(value: unknown): number | null {
  if (value === undefined) return 5;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  if (value < 1) return 1;
  if (value > 20) return 20;
  return value;
}

function invalid(): { ok: false; message: string } {
  return { ok: false, message: "The arguments are not valid." };
}

function stringField(args: Record<string, unknown>, key: string, allowEmpty: boolean): string | null {
  const value = args[key];
  if (typeof value !== "string") return null;
  if (!allowEmpty && value.length === 0) return null;
  return value;
}

function optionalPath(args: Record<string, unknown>): string | null {
  const value = args["path"];
  if (value === undefined) return ".";
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

function countField(args: Record<string, unknown>, key: string, fallback: number): number | null {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function requestFor(action: Action, folder: string): DecideRequest {
  switch (action.kind) {
    case "read":
    case "search":
    case "history":
      return {
        tool: action.kind,
        effect: "read",
        contained: true,
        command: null,
        alwaysAsk: false,
        settingsChange: false,
        review: null,
        connector: null,
      };
    case "write":
    case "edit":
      return {
        tool: action.kind,
        effect: "write",
        contained: contained(resolve(folder, action.path), [folder]),
        command: null,
        alwaysAsk: false,
        settingsChange: false,
        review: null,
        connector: null,
      };
    case "shell": {
      const classified = classifyCommand(action.command, folder, folder);
      return {
        tool: "shell",
        effect: classified.effect,
        contained: false,
        command: action.command,
        alwaysAsk: classified.alwaysAsk,
        settingsChange: false,
        review: null,
        connector: null,
      };
    }
    default:
      return unreachable(action);
  }
}

function needsApproval(): ToolOutcome {
  return outcome("denied", "Needs approval", "This call needs approval before it can run.");
}

function refusal(decision: Decision): ToolOutcome | null {
  switch (decision) {
    case "allow":
      return null;
    case "ask":
      return needsApproval();
    case "deny":
      return outcome("denied", "Not allowed", "This call is not allowed.");
    default:
      return unreachable(decision);
  }
}

function touchesSecrets(secrets: string, folder: string, action: Action): boolean {
  switch (action.kind) {
    case "read":
    case "write":
    case "edit":
    case "search":
      return isSecretsTarget(secrets, resolve(folder, action.path));
    case "history":
      return false;
    case "shell":
      return commandReferencesFile(action.command, folder, secrets);
    default:
      return unreachable(action);
  }
}

function isSecretsTarget(secrets: string, candidate: string): boolean {
  const resolved = resolve(candidate);
  if (resolved === secrets) return true;
  let realSecrets: string;
  try {
    realSecrets = realpathSync(secrets);
  } catch {
    return false;
  }
  if (resolved === realSecrets) return true;
  try {
    return realpathSync(resolved) === realSecrets;
  } catch {
    return false;
  }
}

async function perform(
  folder: string,
  secrets: string,
  action: Action,
  signal: AbortSignal,
  env: ToolEnvironment,
  botId: string,
  turnId: string,
  conversationId: string,
): Promise<ToolOutcome> {
  switch (action.kind) {
    case "read":
      return readTool(resolve(folder, action.path), action.offset, action.limit, signal);
    case "write":
      return writeTool(resolve(folder, action.path), action.content, action.path, [folder], signal, folder);
    case "edit":
      return editTool(resolve(folder, action.path), action.old, action.replacement, action.path, signal, folder);
    case "search":
      return searchTool(folder, resolve(folder, action.path), action.query, secrets, signal);
    case "shell":
      return runShell(action.command, folder, signal, env, botId, turnId);
    case "history":
      if (isAborted(signal)) return stopped();
      return searchHistory(env.db, historyConversation(env.db, conversationId), action.query, action.limit, env.dataDir);
    default:
      return unreachable(action);
  }
}

async function readTool(target: string, offset: number, limit: number, signal: AbortSignal): Promise<ToolOutcome> {
  if (isAborted(signal)) return stopped();
  let info;
  try {
    info = await stat(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return outcome("failed", "No such file", "No such file");
    throw error;
  }
  if (info.isDirectory()) {
    const names = (await readdir(target)).sort((left, right) => left.localeCompare(right));
    const text = names.slice(0, DIRECTORY_CAP).join("\n");
    return outcome("done", text, text);
  }
  if (isAborted(signal)) return stopped();
  if (info.size > IMAGE_LIMIT_BYTES) {
    const head = await readPrefix(target, 12);
    if (imageMediaType(head) !== null) return outcome("failed", "Image too large", tooLargeText(info.size));
  }
  const buffer = await readFile(target);
  const image = imagePayload(buffer);
  if (image.kind === "image") return imageOutcome(image, target);
  if (image.kind === "too-large") return outcome("failed", "Image too large", tooLargeText(image.bytes));
  if (buffer.includes(0)) return outcome("failed", "Not a text file", "Not a text file");
  const text = textLines(buffer.toString("utf8")).slice(offset, offset + limit).join("\n");
  return outcome("done", text, text);
}

async function factsCapRefusal(folder: string, target: string, next: string): Promise<ToolOutcome | null> {
  if (next.length <= FACTS_CAP || !(await isFactsFile(folder, target))) return null;
  const current = await readFile(target, "utf8").then(
    (existing) => existing.length,
    () => 0,
  );
  if (next.length <= current) return null;
  const message = factsOverCapMessage(next.length);
  return outcome("failed", message, message);
}

async function isFactsFile(folder: string, target: string): Promise<boolean> {
  const facts = resolve(folder, "memory", "facts.md");
  if (resolve(target) === facts) return true;
  try {
    return (await realpath(target)) === (await realpath(facts));
  } catch {
    return false;
  }
}

async function writeTool(
  target: string,
  content: string,
  display: string,
  roots: readonly string[],
  signal: AbortSignal,
  folder: string,
): Promise<ToolOutcome> {
  if (isAborted(signal)) return stopped();
  const refused = await factsCapRefusal(folder, target, content);
  if (refused !== null) return refused;
  const parent = dirname(target);
  try {
    const info = await stat(parent);
    if (!info.isDirectory()) return outcome("failed", "Not a directory", "Not a directory");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    if (!contained(parent, roots)) {
      return outcome(
        "failed",
        "Cannot create a directory outside the working folder.",
        "Cannot create a directory outside the working folder.",
      );
    }
    if (isAborted(signal)) return stopped();
    await mkdir(parent, { recursive: true, mode: DIRECTORY_MODE });
  }
  if (isAborted(signal)) return stopped();
  await writeFile(target, content, { encoding: "utf8", mode: FILE_MODE });
  const summary = `Wrote ${display}`;
  return outcome("done", summary, summary);
}

async function editTool(
  target: string,
  old: string,
  replacement: string,
  display: string,
  signal: AbortSignal,
  folder: string,
): Promise<ToolOutcome> {
  if (isAborted(signal)) return stopped();
  let buffer: Buffer;
  try {
    buffer = await readFile(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return outcome("failed", "No such file", "No such file");
    throw error;
  }
  if (buffer.includes(0)) return outcome("failed", "Not a text file", "Not a text file");
  const content = buffer.toString("utf8");
  const start = content.indexOf(old);
  if (start < 0) return outcome("failed", "No match", "No match");
  if (content.indexOf(old, start + old.length) !== -1) {
    return outcome("failed", "More than one match", "More than one match");
  }
  if (isAborted(signal)) return stopped();
  const next = `${content.slice(0, start)}${replacement}${content.slice(start + old.length)}`;
  const refused = await factsCapRefusal(folder, target, next);
  if (refused !== null) return refused;
  await writeFile(target, next, { encoding: "utf8", mode: FILE_MODE });
  const summary = `Edited ${display}`;
  return outcome("done", summary, summary);
}

async function searchTool(
  work: string,
  target: string,
  query: string,
  secrets: string,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  if (isAborted(signal)) return stopped();
  let info;
  try {
    info = await stat(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return outcome("failed", "No such file", "No such file");
    throw error;
  }
  const matches: string[] = [];
  if (info.isDirectory()) {
    await walk(work, target, query, secrets, signal, matches);
  } else {
    const text = await readSearchText(target);
    if (text === null) return outcome("failed", "Not a text file", "Not a text file");
    appendTextMatches(work, target, text, query, matches);
  }
  if (isAborted(signal)) return stopped();
  if (matches.length === 0) return outcome("done", "No matches", "No matches");
  const text = matches.slice(0, SEARCH_CAP).join("\n");
  return outcome("done", text, text);
}

async function walk(
  work: string,
  dir: string,
  query: string,
  secrets: string,
  signal: AbortSignal,
  matches: string[],
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (isAborted(signal) || matches.length >= SEARCH_CAP) return;
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === SECRETS_FILENAME) continue;
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(work, full, query, secrets, signal, matches);
      continue;
    }
    if (!entry.isFile()) continue;
    if (isSecretsTarget(secrets, full)) continue;
    const text = await readSearchText(full);
    if (text === null) continue;
    appendTextMatches(work, full, text, query, matches);
  }
}

async function readSearchText(file: string): Promise<string | null> {
  const buffer = await readFile(file);
  if (buffer.includes(0)) return null;
  return buffer.toString("utf8");
}

function appendTextMatches(work: string, file: string, text: string, query: string, matches: string[]): void {
  const display = displayPath(work, file);
  const lines = textLines(text);
  for (let index = 0; index < lines.length; index += 1) {
    if (matches.length >= SEARCH_CAP) return;
    const line = lines[index];
    if (line === undefined || !line.includes(query)) continue;
    matches.push(`${display}:${String(index + 1)}: ${line}`);
  }
}

function displayPath(work: string, file: string): string {
  const rel = relative(work, file);
  if (rel.length === 0) return ".";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return file;
  return rel;
}

const SHELL_LIMIT_DEFAULT_MS = 10 * 60 * 1000;
const SHELL_DRAIN_MS = 250;

function shellLimitMs(): number {
  const value = Number(process.env["CLASSIFY_SHELL_TIMEOUT_MS"]);
  return Number.isInteger(value) && value > 0 ? value : SHELL_LIMIT_DEFAULT_MS;
}

async function runShell(
  command: string,
  cwd: string,
  signal: AbortSignal,
  env: ToolEnvironment,
  botId: string,
  turnId: string,
): Promise<ToolOutcome> {
  if (isAborted(signal)) return stopped();
  const scratch = await ensureScratchDir(env.dataDir, "bots", scratchName(botId));
  if (isAborted(signal)) return stopped();
  return new Promise((resolvePromise) => {
    let child: ChildProcess;
    try {
      child = spawn("/bin/sh", ["-c", command], {
        cwd,
        env: shellEnv(env.dataDir, scratch, turnId),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to start the command.";
      resolvePromise(outcome("failed", message, message));
      return;
    }
    const captured = new ShellOutput(cwd, `${turnId}-${randomUUID()}`);
    const capture = (chunk: Buffer | string): void => {
      captured.add(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    let settled = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: ToolOutcome): void => {
      if (settled) return;
      settled = true;
      if (stopTimer !== undefined) clearTimeout(stopTimer);
      signal.removeEventListener("abort", onAbort);
      resolvePromise(result);
    };
    const onAbort = (): void => {
      const pid = child.pid;
      const children = descendantPids(pid);
      for (const childPid of children) signalPid(childPid);
      if (children.length === 0) {
        killGroup(pid);
        return;
      }
      stopTimer = setTimeout(() => {
        killGroup(pid);
      }, 50);
      stopTimer.unref();
    };
    if (isAborted(signal)) onAbort();
    else signal.addEventListener("abort", onAbort);
    child.once("error", (error: Error) => {
      finish(outcome("failed", error.message, error.message));
    });
    const complete = (code: number | null, note: string): void => {
      if (settled) return;
      if (exitTimer !== undefined) clearTimeout(exitTimer);
      if (limitTimer !== undefined) clearTimeout(limitTimer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const output = captured.finish() + note;
      if (isAborted(signal)) {
        finish(stopped());
        return;
      }
      if (note.length > 0 && code === null) {
        finish(outcome("failed", output, output));
        return;
      }
      if (code === 0) {
        finish(outcome("done", output, output));
        return;
      }
      const exit = code === null ? "unknown" : String(code);
      const text = output.length > 0 ? `Exit code ${exit}\n${output}` : `Exit code ${exit}`;
      finish(outcome("failed", text, text));
    };
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    const limitMs = shellLimitMs();
    const limitTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      killGroup(child.pid);
      complete(null, `\n[shell call killed after ${String(limitMs / 1000)}s; output above is what it had printed]\n[Start a command Worker for work that takes this long: classify worker start --kind command]\n`);
    }, limitMs);
    limitTimer.unref();
    child.once("exit", (code) => {
      exitTimer = setTimeout(() => {
        complete(code, "\n[the command exited, but a background process still holds its output; returned without waiting for it]\n[Use a command Worker for long work: classify worker start --kind command]\n");
      }, SHELL_DRAIN_MS);
      exitTimer.unref();
    });
    child.once("close", (code) => {
      complete(code, "");
    });
  });
}

function shellEnv(dataDir: string, scratch: string, turnId: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === TURN_TOKEN_ENV || key === CREDENTIALS_DIRECTORY_ENV) continue;
    if (typeof value === "string") env[key] = value;
  }
  env["MARU_HOME"] = dataDir;
  env["TMPDIR"] = scratch;
  const token = tokenForTurn(turnId);
  if (token !== null) env[TURN_TOKEN_ENV] = token;
  return env;
}

function descendantPids(pid: number | undefined): number[] {
  if (pid === undefined || pid <= 0) return [];
  const found: number[] = [];
  const pending = [pid];
  const seen = new Set<number>([pid]);
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    const raw = childList(current);
    if (raw === null) continue;
    for (const part of raw.trim().split(/\s+/u)) {
      if (part.length === 0) continue;
      const childPid = Number(part);
      if (!Number.isInteger(childPid) || childPid <= 0 || seen.has(childPid)) continue;
      seen.add(childPid);
      found.push(childPid);
      pending.push(childPid);
    }
  }
  return found;
}

function childList(pid: number): string | null {
  try {
    return readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, "utf8");
  } catch {
    return null;
  }
}

function signalPid(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {} // oxlint-disable-line no-empty
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {} // oxlint-disable-line no-empty
  }
}

async function ensureBotFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(folder, DIRECTORY_MODE);
}

function textLines(content: string): string[] {
  if (content.length === 0) return [];
  const normalized = content.endsWith("\n") ? content.slice(0, -1) : content;
  return normalized.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function quickRefusal(): ToolOutcome {
  return outcome("denied", "Not allowed in Quick chat", QUICK_REFUSAL);
}

function outcome(status: ToolOutcome["status"], summary: string, text: string, connect?: ConnectIntent): ToolOutcome {
  return {
    status,
    summary: capSummary(redactStoredText(summary)),
    text: capText(redactStoredText(text)),
    ...(connect === undefined ? {} : { connect }),
  };
}

function imageOutcome(
  image: { readonly mediaType: string; readonly data: string; readonly bytes: number },
  target: string,
): ToolOutcome {
  const summary = `Read ${basename(target)} (${image.mediaType}, ${sizeText(image.bytes)})`;
  return {
    status: "done",
    summary: capSummary(redactStoredText(summary)),
    text: capText(redactStoredText(summary)),
    content: [imageContent(image)],
  };
}

async function readPrefix(target: string, length: number): Promise<Uint8Array> {
  const handle = await open(target, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, read.bytesRead);
  } finally {
    await handle.close();
  }
}

function stopped(): ToolOutcome {
  return outcome("failed", "Stopped.", "Stopped.");
}

function capSummary(summary: string): string {
  const newline = summary.indexOf("\n");
  const line = newline === -1 ? summary : summary.slice(0, newline);
  return line.length <= SUMMARY_LIMIT ? line : line.slice(0, SUMMARY_LIMIT);
}

function capText(text: string): string {
  if (text.length <= TEXT_LIMIT) return text;
  return `${text.slice(0, TEXT_LIMIT)}${TRUNCATED}`;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function unreachable(value: never): never {
  throw new Error(`unhandled tool case ${String(value)}`);
}
