import { MESSAGE_ATTACHMENTS_MAX } from "./media.js";
import { featureList } from "./features.js";
import {
  voiceCallCloseParams,
  voiceCallDuplexStatusParams,
  voiceCallDuplexStatusResult,
  voiceCallInterruptParams,
  voiceCallOpenParams,
  voiceCallOpenResult,
} from "./voice-call.js";
import {
  teamRoute,
  teamRouteLogRow,
  teamRoutingRule,
  teamMemoryRule,
  memoryScopeKind,
  memoryStatus,
  memoryKind,
  memoryRetention,
  memoryRetireReason,
  memoryRecallScope,
  memorySummary,
  memoryDetail,
  memorySubject,
  memoryTags,
  memoryWarnings,
  memoryRecord,
  memoryRecordSummary,
  memoryScopeSummary,
  memoryPrefetchReceiptSummary,
  memoryExternalKind,
  memoryExternalSource,
  memoryExternalHit,
  memoryExportTarget,
  memoryConsolidationRun,
  memoryConsolidationChange,
  memoryConsolidationDate,
  memoryHealth,
  memoryTreeScope,
  memorySearchStatus,
  memoryDocumentCounts,
  memoryDocumentApplied,
  memorySourceFile,
  memoryProviderKind,
  memoryHistoryKind,
  memoryHistoryRun,
  memorySettings,
  memoryAgentEndpoint,
  MEMORY_KEEP_DAYS_MAX,
  memorySaveStatus,
  memoryProvenStage,
  MAX_TEAM_ROUTE_LOG_ROWS,
  TEAM_MEMBER_LIMIT,
  catchUp,
  replySuggestion,
  replyStyle,
  cleanupPolicy,
  cleanupPolicyPatch,
  memorySyncSettings,
  memorySyncSettingsPatch,
  voiceDuplexSettings,
  voiceDuplexSettingsPatch,
  SUGGESTION_EVENTS,
  account,
  AGENT_ENGINES,
  allowlist,
  appearance,
  approval,
  evalJob,
  draftPreview,
  elicitation,
  elicitationAction,
  PUSH_ENVIRONMENTS,
  pushToken,
  pushTopic,
  artifactListEntry,
  attachment,
  commentInput,
  MESSAGE_COMMENTS_MAX,
  base64url,
  bot,
  botAppearance,
  botFile,
  botTeams,
  botTemplate,
  appearanceFields,
  chain,
  chainEntry,
  choiceRequest,
  runRequest,
  SECRET_VALUE_MAX,
  secretCard,
  webSearchProviderName,
  webSearchState,
  typesafeState,
  WEB_SEARCH_PROVIDERS,
  voiceApiKey,
  voiceInstallTarget,
  voiceStatus,
  voiceTtsVoice,
  ttsText,
  ttsPiece,
  sttTranscript,
  voiceAudio,
  voiceLanguage,
  soul,
  soulApply,
  handoffMode,
  handoffDefault,
  handoffRoute,
  handoffSeconds,
  historyTokens,
  personName,
  soulChange,
  soulSection,
  soulText,
  envSettingName,
  secretRequest,
  catalogPlugin,
  connection,
  connectionAddress,
  connector,
  connectorAuth,
  connectorTarget,
  conversation,
  count,
  device,
  deviceReport,
  machine,
  machineId,
  effort,
  run,
  emoji,
  filePath,
  vaultStatus,
  modelId,
  vaultTool,
  importSourceName,
  fullAccessConfirmation,
  HTTP_PROVIDERS,
  id,
  idempotencyKey as key,
  keyField,
  label,
  clientPrefs,
  toolName,
  message,
  modelList,
  modelApplyParams,
  modelApplyResult,
  oauthCredential,
  permissionMode,
  pin,
  agent,
  precheckCommand,
  routine,
  routineRun,
  schedule,
  hook,
  hookEvents,
  hookSecret,
  checkInMinutes,
  approvalMinutes,
  wake,
  wakeNote,
  HOOK_KINDS,
  WORKER_FINISH_STATUSES,
  WORKER_KINDS,
  WORKER_STATUSES,
  worker,
  workerDefault,
  workerEngine,
  workerLinks,
  workerModel,
  workerPrompt,
  workerRequest,
  workerAdapter,
  workerCommand,
  workerProgress,
  workerProgressEverySeconds,
  workerProgressFile,
  ADAPTER_NAMES,
  pinnedBots,
  hiddenBots,
  pluginRecord,
  pluginSkipped,
  queuedItem,
  seq,
  settingValues,
  settings,
  taskModels,
  taskPatch,
  taskTierName,
  signInEngine,
  designCard,
  designOrigin,
  designOverrides,
  signalProject,
  skillEvidence,
  skillInfo,
  skillLoop,
  skillProposal,
  skillRun,
  SKILL_PROPOSAL_STATUSES,
  slug,
  text,
  timestamp,
  CONNECTION_TOOLS_MAX,
  toolRule,
  turn,
  url,
  move,
  moveBlocker,
  moveFolder,
  moveSignIn,
  moveSsh,
  reach,
  connectInfo,
  DOCUMENT_KINDS,
  documentRecord,
  yjsUpdate,
  backupClock,
  backupRun,
  backupSchedule,
  collectionFilter,
  collectionGroup,
  collectionRow,
  collectionSort,
  usageList,
  tokenUsage,
  releaseVersion,
  TODO_DAILY_LIMIT,
  todo,
  todoDate,
  todoSource,
  todoText,
} from "./model.js";
import { COMPUTER_METHODS } from "./computer.js";
import { DESKTOP_METHODS } from "./desktop-methods.js";
import { DEVICE_WORK_METHODS } from "./device-work.js";
import { INSPECT_METHODS } from "./inspect-methods.js";
import { execCommand, execParams, execResult } from "./exec.js";
import { array, boolean, integer, jsonObject, jsonValue, nullable, object, oneOf, string, tagged, type Infer, type Schema } from "./schema.js";

export const DEVICE_UPDATE_STATES = ["started", "current", "busy", "queued", "old", "failed"] as const;

const empty = object({});
const watermark = { eventSeq: seq };
const documentRevision = object({
  id,
  author: string({ min: 1, max: 200 }),
  created: timestamp,
  body: string({ max: 2_097_152 }),
  props: jsonValue,
});

const importKind = oneOf(["notion", "obsidian"] as const);
const importRole = oneOf(["page", "collection", "row", "attachment", "other"] as const);
const namedCount = object({ name: string({ min: 1, max: 200 }), count });
const importCounts = object({
  pages: count,
  collections: count,
  rows: count,
  properties: array(namedCount, { max: 500 }),
  propertyValues: array(namedCount, { max: 500 }),
  relationEdges: array(namedCount, { max: 500 }),
  attachments: count,
  internalLinks: count,
});
const convertedDocument = object(
  {
    sourceId: string({ min: 1, max: 512 }),
    kind: oneOf(DOCUMENT_KINDS),
    parentSourceId: nullable(string({ min: 1, max: 512 })),
    position: string({ min: 1, max: 1024 }),
    title: string({ max: 10_000 }),
    body: string({ max: 2_097_152 }),
    created: timestamp,
    updated: timestamp,
    sourcePlain: string({ max: 2_097_152 }),
  },
  {
    props: jsonValue,
    schema: jsonValue,
    views: jsonValue,
    attachments: array(object({ name: string({ min: 1, max: 1024 }) }), { max: 100 }),
  },
);
const importSkip = object(
  { rule: string({ min: 1, max: 200 }), count },
  {
    type: string({ min: 1, max: 200 }),
    sourceId: string({ min: 1, max: 512 }),
    title: string({ max: 10_000 }),
    role: importRole,
  },
);
const importMissing = object(
  {
    sourceId: string({ min: 1, max: 512 }),
    reason: string({ min: 1, max: 500 }),
    role: importRole,
  },
  { title: string({ max: 10_000 }) },
);
const attachmentFailure = object({
  page: string({ min: 1, max: 512 }),
  name: string({ min: 1, max: 1024 }),
  reason: string({ min: 1, max: 500 }),
});
const externalFile = object({
  page: string({ min: 1, max: 512 }),
  url: string({ min: 1, max: 2000 }),
});

const onlyTrue: Schema<true> = {
  check: (value, path, issues) => {
    if (value === true) return true;
    issues.push({ path, message: "must be true" });
    return false;
  },
};

const onlyFalse: Schema<false> = {
  check: (value, path, issues) => {
    if (value === false) return true;
    issues.push({ path, message: "must be false" });
    return false;
  },
};

const teamMemoryText = string({ min: 1, max: 240 });
const teamRoutingText = string({ min: 1, max: 2000 });
const teamRoutingResult = {
  rules: array(teamRoutingRule, { max: 1000 }),
  tokens: count,
  cap: integer({ min: 1 }),
  max: integer({ min: 1 }),
};

const mcpTokenSecret = string({
  min: 52,
  max: 56,
  pattern: /^(?:classify|maru)_mcp_[A-Za-z0-9_-]{43}$/,
  message: "must be an MCP token",
});

const mcpToken = object({
  id,
  name: label,
  scope: oneOf(["read", "write"] as const),
  created: timestamp,
  lastUsed: nullable(timestamp),
  revoked: nullable(timestamp),
});

const botSettings = {
  appearance,
  chain,
  effort: nullable(effort),
  permission: nullable(permissionMode),
  confirm: fullAccessConfirmation,
  allowlist,
  device: nullable(id),
  tier: nullable(taskTierName),
};

const botCreateParams = object(
  { id, name: label },
  {
    conversation: id, template: slug, instructions: text, ...botSettings, greet: boolean,
    greetingLanguage: oneOf(["en", "ko"] as const),
  },
);

const botUpdateParams = object(
  { id, key },
  {
    name: label, ...botSettings, checkIn: nullable(checkInMinutes), handoff: nullable(handoffMode),
    handoffCountdown: boolean, approvalMinutes: nullable(approvalMinutes),
  },
);

const botDeleteParams = object({ id, key });

const teamUpdateFields = { title: label, coordinator: id, members: array(id, { min: 1, max: TEAM_MEMBER_LIMIT }) };

const teamCreateParams = object({ id, title: label, coordinator: id, members: array(id, { min: 1, max: TEAM_MEMBER_LIMIT }) });
const teamUpdateParams = object({ id, key }, teamUpdateFields);
const teamDeleteParams = object({ id, key });

const botApplyChange = tagged("method", {
  "bot.delete": object({ id }),
  "team.delete": object({ id }),
  "team.update": object({ id }, teamUpdateFields),
});
export type BotApplyChange = Infer<typeof botApplyChange>;
export const botApplyChanges = array(botApplyChange, { min: 1, max: 50 });

const botApplyApplied = tagged("method", {
  "bot.delete": object({ id }),
  "team.delete": object({ id }),
  "team.update": object({ id, team: conversation }),
});

const designerWeekly = object(
  { enabled: boolean, lastRunAt: nullable(timestamp), nextRunAt: nullable(timestamp) },
  { ran: oneOf(["card", "quiet", "error"] as const) },
);

function withFieldRules<S extends Schema<unknown>>(
  schema: S,
  rules: (value: Record<string, unknown>, fail: (field: string, message: string) => void) => void,
): S {
  return {
    ...schema,
    check: (value, path, issues, fields) => {
      if (!schema.check(value, path, issues, fields)) return false;
      const before = issues.length;
      rules(value as Record<string, unknown>, (field, message) => {
        issues.push({ path: path === "" ? field : `${path}.${field}`, message });
      });
      return issues.length === before;
    },
  };
}

const completion = oneOf(["run", "checks", "merge"] as const);
const workerBatch = object(
  {
    tasks: array(object(
      { title: label, prompt: workerPrompt, after: array(integer({ min: 0, max: 7 }), { max: 8 }) },
      { resource: id, required: completion },
    ), { max: 7 }),
  },
  { slots: integer({ min: 1, max: 8 }), resource: id, required: completion },
);

const workerStartParams = withFieldRules(
  object(
    { id, title: label, kind: oneOf(WORKER_KINDS) },
    {
      bot: id,
      conversation: id,
      prompt: workerPrompt,
      engine: workerEngine,
      status: oneOf(WORKER_STATUSES),
      links: workerLinks,
      adapter: workerAdapter,
      folder: filePath,
      device: id,
      model: workerModel,
      env: array(envSettingName, { max: 8 }),
      account: id,
      withoutTeamRules: onlyTrue,
      withoutPstack: onlyTrue,
      worktree: boolean,
      batch: workerBatch,
      command: workerCommand,
      progressFile: workerProgressFile,
      progressEverySeconds: workerProgressEverySeconds,
    },
  ),
  (value, fail) => {
    if (value.batch !== undefined) {
      if (value.kind !== "local-agent" || value.status !== undefined || value.adapter !== undefined ||
          value.worktree === false || value.folder === undefined || value.engine === undefined) {
        fail("batch", "a batch needs a local-agent engine, git folder and isolated worktrees");
      }
      if ((value.batch as Infer<typeof workerBatch>).tasks.some((task, index) => task.after.some((dep) => dep > index))) {
        fail("batch", "each dependency must refer to an earlier task");
      }
    }
    if (value.kind === "command") {
      if (value.command === undefined) fail("command", "a command Worker needs command");
      for (const field of ["engine", "model", "account", "adapter", "worktree"] as const) {
        if (value[field] !== undefined) fail(field, `a command Worker takes no ${field}`);
      }
      return;
    }
    for (const field of ["command", "progressFile", "progressEverySeconds"] as const) {
      if (value[field] !== undefined) fail(field, `${field} goes only to a command Worker`);
    }
    if (value.prompt === undefined) fail("prompt", "is required");
  },
);

export const METHODS = {
  hello: {
    params: object({ protocol: integer({ min: 1 }), device: id, signature: base64url, lastSeq: nullable(seq) }),
    result: object({ device: id, eventSeq: seq }, { dataId: id }),
  },
  "app.version": {
    params: object({ version: releaseVersion, minServer: releaseVersion }),
    result: object(
      { version: releaseVersion, minDesktop: releaseVersion },
      {
        features: featureList,
        events: featureList,
        pstack: object({
          engines: array(string({ min: 1, max: 32 }), { max: 16 }),
          primaryOnly: boolean,
          version: string({ min: 1, max: 32, pattern: /^[0-9]+\.[0-9]+\.[0-9]+$/, message: "must be a version" }),
        }),
      },
    ),
  },
  "connect.info": {
    params: empty,
    result: connectInfo,
  },
  "server.update": {
    params: object({ version: releaseVersion }),
    result: object({ from: releaseVersion, to: releaseVersion }),
  },
  "devices.update": {
    params: object({ version: releaseVersion }, { device: id }),
    result: object({
      devices: array(
        object(
          { device: id, name: string({ min: 1, max: 200 }), state: oneOf(DEVICE_UPDATE_STATES) },
          { workers: integer({ min: 1 }), message: string({ max: 2000 }) },
        ),
      ),
    }),
  },

  "bot.list": {
    params: empty,
    result: object({ bots: array(bot), conversations: array(conversation) }, watermark),
  },
  "bot.create": {
    params: botCreateParams,
    result: bot,
  },
  "bot.templates": {
    params: empty,
    result: object({ templates: array(botTemplate) }),
  },
  "bot.update": {
    params: botUpdateParams,
    result: bot,
  },
  "bot.delete": {
    params: botDeleteParams,
    result: empty,
  },
  "bot.apply": {
    params: object({ key, changes: botApplyChanges }),
    result: object({ applied: array(botApplyApplied, { max: 50 }) }),
  },
  "bot.message": {
    params: object(
      { bot: string({ min: 1, max: 200 }), text, key },
      { from: id, handoff: oneOf(["send", "skip"] as const), urgent: boolean, require: completion },
    ),
    result: object(
      { message: id, turn: nullable(id), state: oneOf(["started", "queued", "refused"] as const) },
      { position: integer({ min: 1 }), behind: id, reason: text },
    ),
  },
  "bot.files.list": {
    params: object({ bot: id }, { dir: filePath }),
    result: object({ files: array(botFile) }),
  },
  "bot.files.read": {
    params: object({ bot: id, path: filePath }),
    result: object({ path: filePath, text, modifiedAt: timestamp }),
  },
  "bot.files.write": {
    params: object({ bot: id, path: filePath, text, key }, { baseModifiedAt: timestamp }),
    result: botFile,
  },
  "bot.files.delete": {
    params: object({ bot: id, path: filePath, key }),
    result: empty,
  },
  "bot.soul.get": {
    params: object({}, { id }),
    result: soul,
  },
  "bot.soul.update": {
    params: object({ section: soulSection, text: soulText, key }, { id }),
    result: object({ change: soulChange }),
  },
  "bot.soul.history": {
    params: object({}, { id, limit: integer({ min: 1, max: 200 }) }),
    result: object({ changes: array(soulChange, { max: 200 }) }),
  },
  "bot.soul.revert": {
    params: object({ id, change: id, key }),
    result: object({ change: soulChange }),
  },
  "bot.soul.resolve": {
    params: object({ id, change: id, decision: oneOf(["approve", "deny"] as const), key }),
    result: object({ change: soulChange }),
  },
  "handoff.answer": {
    params: object({ message: id, choice: oneOf(["hand", "keep"] as const), key }),
    result: object({ route: handoffRoute }),
  },
  "handoff.hold": {
    params: object({ message: id, hold: boolean, key }),
    result: object({ route: handoffRoute }),
  },
  "handoff.undo": {
    params: object({ message: id, bot: id, key }),
    result: object({ route: handoffRoute }),
  },
  "profile.read": {
    params: empty,
    result: object({ text, modifiedAt: nullable(timestamp) }),
  },
  "profile.write": {
    params: object({ text, key }, { baseModifiedAt: timestamp }),
    result: object({ text, modifiedAt: timestamp }),
  },

  "conversation.read": {
    params: object({ conversation: id }, { before: seq, limit: integer({ min: 1, max: 500 }) }),
    result: object(
      { eventSeq: seq, messages: array(message), turns: array(turn), more: boolean },
      { reactions: array(object({ message: id, bot: nullable(id), emoji })) },
    ),
  },
  "message.search": {
    params: object(
      { query: string({ min: 1, max: 1000 }) },
      { conversation: id, bot: id, from: timestamp, to: timestamp, limit: integer({ min: 1, max: 50 }) },
    ),
    result: object({
      hits: array(
        object({
          message: id,
          conversation: id,
          bot: id,
          seq,
          createdAt: timestamp,
          snippet: string({ max: 2000 }),
        }),
        { max: 50 },
      ),
    }),
  },
  "artifact.list": {
    params: object(
      {},
      {
        conversationId: id,
        botId: id,
        limit: integer({ min: 1, max: 200 }),
        before: string({ min: 1, max: 400 }),
      },
    ),
    result: object(
      { artifacts: array(artifactListEntry, { max: 200 }), more: boolean },
      { next: string({ min: 1, max: 400 }) },
    ),
  },
  "conversation.send": {
    params: object(
      { conversation: id, id, text },
      {
        attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }),
        replyTo: id,
        interrupt: onlyTrue,
        comments: array(commentInput, { max: MESSAGE_COMMENTS_MAX }),
      },
    ),
    result: object({ message: id, turn: id }),
  },
  "conversation.post": {
    params: object(
      { id, text, key, post: oneOf(["message", "progress", "file", "quiet", "ask", "run", "secret"]) },
      {
        conversation: id,
        file: filePath,
        files: array(filePath, { min: 2, max: MESSAGE_ATTACHMENTS_MAX }),
        choice: choiceRequest,
        run: runRequest,
        secret: secretRequest,
      },
    ),
    result: object({ message: nullable(id) }),
  },
  "secret.answer": {
    params: tagged("by", {
      save: object({ message: id, key, value: string({ min: 1, max: SECRET_VALUE_MAX }) }),
      cancel: object({ message: id, key }),
    }),
    result: secretCard,
  },
  "conversation.stop": {
    params: object({ conversation: id, key }),
    result: empty,
  },
  "conversation.retry": {
    params: object({ conversation: id, turn: id, key }),
    result: object({ turn: id }),
  },
  "conversation.edit": {
    params: object(
      { conversation: id, message: id, text, key },
      {
        attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }),
        comments: array(commentInput, { max: MESSAGE_COMMENTS_MAX }),
      },
    ),
    result: object({ turn: id }),
  },
  "conversation.queue.list": {
    params: object({ conversation: id }),
    result: object({ items: array(queuedItem, { max: 1000 }) }),
  },
  "conversation.queue.edit": {
    params: object({ conversation: id, turn: id, text, key }),
    result: queuedItem,
  },
  "conversation.queue.remove": {
    params: object({ conversation: id, turn: id, key }),
    result: object({}),
  },
  "conversation.queue.move": {
    params: object({ conversation: id, turn: id, index: count, key }),
    result: object({ items: array(queuedItem, { max: 1000 }) }),
  },
  "conversation.queue.sendNow": {
    params: object({ conversation: id, turn: id, key }),
    result: object({ turn: id }),
  },
  "conversation.settings": {
    params: object(
      { conversation: id, key },
      {
        model: nullable(chainEntry),
        effort: nullable(effort),
        permission: nullable(permissionMode),
        replySuggest: nullable(onlyFalse),
        confirm: fullAccessConfirmation,
      },
    ),
    result: conversation,
  },
  "quick.open": {
    params: object({ bot: id }),
    result: object({ conversation, expiresAt: timestamp }),
  },
  "quick.clear": {
    params: object({ bot: id }),
    result: empty,
  },
  "quick.continue": {
    params: object({ conversation: id, message: id, id }),
    result: object({ message: id, turn: id }),
  },
  "conversation.markRead": {
    params: object({ conversation: id, seq }),
    result: object({ readSeq: seq, unread: count }),
  },
  "conversation.catchUp": {
    params: object({ conversation: id, after: seq, awayMinutes: count }),
    result: object({ catchUp: nullable(catchUp) }),
  },
  "conversation.catchUp.dismiss": {
    params: object({ conversation: id, after: seq }),
    result: empty,
  },
  "conversation.suggestReply": {
    params: object({ conversation: id, after: seq }),
    result: object({ suggestion: nullable(replySuggestion) }),
  },
  "conversation.suggestReply.mark": {
    params: object({ suggestion: id, event: oneOf(SUGGESTION_EVENTS), key }),
    result: empty,
  },
  "conversation.suggestReply.reset": {
    params: object({ key }),
    result: empty,
  },
  "team.create": {
    params: teamCreateParams,
    result: conversation,
  },
  "team.update": {
    params: teamUpdateParams,
    result: conversation,
  },
  "team.delete": {
    params: teamDeleteParams,
    result: empty,
  },
  "team.reroute": {
    params: object({ post: id, bot: id, key }),
    result: teamRoute,
  },
  "team.handoff": {
    params: object({ bot: label, key }),
    result: teamRoute,
  },
  "team.plan.cancel": {
    params: object({ post: id, key }),
    result: empty,
  },
  "team.routeLog": {
    params: object({}, { since: timestamp }),
    result: object({ rows: array(teamRouteLogRow, { max: MAX_TEAM_ROUTE_LOG_ROWS }) }),
  },
  "team.memory.read": {
    params: object({}, { team: id }),
    result: object({
      rules: array(teamMemoryRule, { max: 1000 }),
      tokens: count,
      cap: integer({ min: 1 }),
    }),
  },
  "team.memory.change": {
    params: tagged("op", {
      add: object({ key, text: teamMemoryText }, { team: id }),
      edit: object({ key, old: teamMemoryText, text: teamMemoryText }, { team: id }),
      remove: object({ key, old: teamMemoryText }, { team: id }),
      clear: object({ key }, { team: id }),
      undo: object({ key, message: id }, { team: id }),
    }),
    result: object({
      rules: array(teamMemoryRule, { max: 1000 }),
      tokens: count,
      cap: integer({ min: 1 }),
      message: id,
    }),
  },
  "team.routing.read": {
    params: object({}, { team: id }),
    result: object(teamRoutingResult),
  },
  "team.routing.change": {
    params: tagged("op", {
      add: object({ key, about: teamRoutingText, bot: label }, { team: id }),
      edit: object({ key, old: teamRoutingText }, { about: teamRoutingText, bot: label, team: id }),
      remove: object({ key, old: teamRoutingText }, { team: id }),
      clear: object({ key }, { team: id }),
      undo: object({ key, message: id }, { team: id }),
    }),
    result: object({ ...teamRoutingResult, message: id }),
  },
  "memory.list": {
    params: object(
      {},
      {
        scopeKind: memoryScopeKind,
        scopeRef: id,
        status: memoryStatus,
        kind: memoryKind,
        botId: id,
        limit: integer({ min: 1, max: 200 }),
        cursor: string({ min: 1, max: 400 }),
      },
    ),
    result: object(
      { records: array(memoryRecordSummary, { max: 200 }), hasMore: boolean },
      { nextCursor: string({ min: 1, max: 400 }) },
    ),
  },
  "memory.status": {
    params: empty,
    result: object(
      {
        pendingReview: count,
        total: count,
        byStatus: object({
          active: count,
          pending_review: count,
          superseded: count,
          retired: count,
          expired: count,
        }),
        byScope: array(memoryScopeSummary, { max: 10_000 }),
        expiringSoon: count,
        stale: count,
        lastReceipt: nullable(memoryPrefetchReceiptSummary),
      },
      {
        health: memoryHealth,
        chunkCount: count,
        lastUpdatedAt: nullable(timestamp),
        lastRebuiltAt: nullable(timestamp),
      },
    ),
  },
  "memory.read": {
    params: object({ id }),
    result: object({ record: memoryRecord }),
  },
  "memory.save": {
    params: object(
      { summary: memorySummary },
      {
        kind: memoryKind,
        scopeKind: memoryScopeKind,
        scopeRef: id,
        botId: id,
        subject: memorySubject,
        tags: memoryTags,
        retention: memoryRetention,
        detail: memoryDetail,
        replaces: id,
        pinned: boolean,
        expiresDays: integer({ min: 1, max: 7 }),
      },
    ),
    result: object(
      { record: memoryRecord, status: memorySaveStatus },
      {
        duplicateOf: id,
        subjectHeldBy: id,
        similarRecordId: id,
        warnings: memoryWarnings,
      },
    ),
  },
  "memory.correct": {
    params: object(
      { id },
      {
        summary: memorySummary,
        subject: memorySubject,
        tags: memoryTags,
        detail: memoryDetail,
        kind: memoryKind,
        retention: memoryRetention,
        scopeKind: memoryScopeKind,
        scopeRef: id,
        pinned: boolean,
      },
    ),
    result: object({ record: memoryRecord, previous: memoryRecord }, { warnings: memoryWarnings }),
  },
  "memory.approve": {
    params: object({ id }),
    result: object({ record: memoryRecord }),
  },
  "memory.reject": {
    params: object({ id }),
    result: object({ record: memoryRecord }),
  },
  "memory.retire": {
    params: object({ id, reason: memoryRetireReason }),
    result: object({ record: memoryRecord }),
  },
  "memory.restore": {
    params: object({ id }),
    result: object({ record: memoryRecord }),
  },
  "memory.reindex": {
    params: empty,
    result: object({ imported: count, mirrored: count, indexed: count, rebuiltAt: timestamp }),
  },
  "memory.recall": {
    params: object(
      { query: string({ min: 1, max: 400 }) },
      { scope: memoryRecallScope, kind: memoryKind, limit: integer({ min: 1, max: 10 }) },
    ),
    result: object(
      { records: array(memoryRecordSummary, { max: 10 }) },
      { external: array(memoryExternalHit, { max: 50 }) },
    ),
  },
  "memory.source.add": {
    params: object(
      { kind: memoryExternalKind, device: id, path: string({ min: 1, max: 4096 }) },
      {
        label: string({ min: 1, max: 128 }),
        include: array(string({ min: 1, max: 1024 }), { max: 100 }),
        exclude: array(string({ min: 1, max: 1024 }), { max: 100 }),
      },
    ),
    result: object({ source: memoryExternalSource }),
  },
  "memory.source.list": {
    params: empty,
    result: object({ sources: array(memoryExternalSource, { max: 500 }) }),
  },
  "memory.source.remove": {
    params: object({ id }),
    result: object({ id }),
  },
  "memory.source.sync": {
    params: object({}, { id }),
    result: object({ sources: array(memoryExternalSource, { max: 500 }) }),
  },
  "memory.export.add": {
    params: object(
      { device: id, path: string({ min: 1, max: 4096 }) },
      { label: string({ min: 1, max: 128 }) },
    ),
    result: object({ target: memoryExportTarget }),
  },
  "memory.export.list": {
    params: empty,
    result: object({ targets: array(memoryExportTarget, { max: 500 }) }),
  },
  "memory.export.run": {
    params: object({}, { id }),
    result: object({ targets: array(memoryExportTarget, { max: 500 }) }),
  },
  "memory.export.remove": {
    params: object({ id }),
    result: object({ id }),
  },
  "memory.consolidate.run": {
    params: object({}, { dryRun: boolean }),
    result: object(
      {
        dryRun: boolean,
        run: nullable(memoryConsolidationRun),
        changes: array(memoryConsolidationChange, { max: 2000 }),
      },
      { historyRun: nullable(memoryHistoryRun) },
    ),
  },
  "memory.consolidate.status": {
    params: empty,
    result: object(
      {
        enabled: boolean,
        lastRun: nullable(memoryConsolidationRun),
        nextScheduledAt: nullable(timestamp),
        fastModelConfigured: boolean,
        lastChangeCount: count,
        pendingCount: count,
      },
      {
        nextRunAt: nullable(timestamp),
        fastModel: boolean,
        running: boolean,
        lastHistoryRun: nullable(memoryHistoryRun),
      },
    ),
  },
  "memory.consolidate.log": {
    params: object({}, { date: memoryConsolidationDate, runId: id, run: id }),
    result: object(
      {
        date: memoryConsolidationDate,
        runId: nullable(id),
        logPath: nullable(string({ max: 1024 })),
        text,
      },
      { markdown: string({ max: 1_000_000 }) },
    ),
  },
  "memory.consolidate.undo": {
    params: object({}, { runId: id, id }),
    result: object({
      runId: id,
      reversed: count,
      skipped: count,
      skippedRecordIds: array(id, { max: 10_000 }),
      undoneAt: timestamp,
    }),
  },
  "memory.diagnose": {
    params: object(
      {},
      { query: string({ min: 1, max: 400 }), id, turn: id },
    ),
    result: object(
      { lastProvenStage: memoryProvenStage },
      { exclusionReason: string({ min: 1, max: 200 }), receiptId: id, recordId: id },
    ),
  },
  "memory.tree": {
    params: empty,
    result: object({ scopes: array(memoryTreeScope, { max: 10_000 }) }),
  },
  "memory.search": {
    params: object(
      { query: string({ min: 1, max: 400 }) },
      {
        scopeKind: memoryScopeKind,
        scopeRef: id,
        kind: memoryKind,
        status: memorySearchStatus,
        limit: integer({ min: 1, max: 50 }),
        cursor: string({ min: 1, max: 400 }),
      },
    ),
    result: object(
      {
        records: array(memoryRecordSummary, { max: 50 }),
        external: array(memoryExternalHit, { max: 50 }),
        hasMore: boolean,
      },
      { nextCursor: string({ min: 1, max: 400 }) },
    ),
  },
  "memory.document.get": {
    params: object({ scopeKind: memoryScopeKind, scopeRef: id }, { kind: memoryKind }),
    result: object({
      scopeKind: memoryScopeKind,
      scopeRef: id,
      kind: nullable(memoryKind),
      markdown: string({ max: 100_000 }),
      version: string({ min: 1, max: 400 }),
      counts: memoryDocumentCounts,
    }),
  },
  "memory.document.save": {
    params: object(
      {
        scopeKind: memoryScopeKind,
        scopeRef: id,
        markdown: string({ max: 200_000 }),
        version: string({ min: 1, max: 400 }),
      },
      { kind: memoryKind },
    ),
    result: object({
      markdown: string({ max: 100_000 }),
      version: string({ min: 1, max: 400 }),
      applied: memoryDocumentApplied,
      warnings: memoryWarnings,
    }),
  },
  "memory.source.set": {
    params: object({ id, enabled: boolean }),
    result: object({ source: memoryExternalSource }),
  },
  "memory.source.providers": {
    params: object({ device: id }),
    result: object({
      deviceId: id,
      checkedAt: timestamp,
      kinds: array(memoryProviderKind, { max: 4 }),
    }),
  },
  "memory.source.tree": {
    params: object({ sourceId: id }),
    result: object({ files: array(memorySourceFile, { max: 2000 }) }),
  },
  "memory.source.read": {
    params: object({ sourceId: id, path: string({ min: 1, max: 1024 }) }),
    result: object({
      path: string({ min: 1, max: 1024 }),
      markdown: string({ max: 1_048_576 }),
      mtime: timestamp,
      truncated: boolean,
    }),
  },
  "memory.history": {
    params: object(
      {},
      {
        kind: memoryHistoryKind,
        date: memoryConsolidationDate,
        limit: integer({ min: 1, max: 100 }),
        cursor: string({ min: 1, max: 400 }),
      },
    ),
    result: object(
      { today: memoryConsolidationDate, runs: array(memoryHistoryRun, { max: 100 }), hasMore: boolean },
      { nextCursor: string({ min: 1, max: 400 }) },
    ),
  },
  "memory.settings.get": {
    params: empty,
    result: memorySettings,
  },
  "memory.settings.update": {
    params: object(
      {},
      {
        autoGenerate: boolean,
        keepDays: nullable(integer({ min: 1, max: MEMORY_KEEP_DAYS_MAX })),
      },
    ),
    result: memorySettings,
  },
  "memory.agent.endpoint": {
    params: empty,
    result: memoryAgentEndpoint,
  },
  "message.react": {
    params: object({ message: id, emoji, key }, { remove: boolean }),
    result: empty,
  },

  "routine.list": {
    params: object({}, { bot: id }),
    result: object({ routines: array(routine) }),
  },
  "routine.create": {
    params: object(
      { id, bot: id, name: label, prompt: text, schedule },
      { enabled: boolean, tier: nullable(taskTierName), precheck: nullable(precheckCommand) },
    ),
    result: routine,
  },
  "routine.update": {
    params: object(
      { id, key },
      { name: label, prompt: text, enabled: boolean, schedule, tier: nullable(taskTierName), precheck: nullable(precheckCommand) },
    ),
    result: routine,
  },
  "routine.delete": {
    params: object({ id, key }),
    result: empty,
  },
  "routine.run": {
    params: object({ id, key }),
    result: routineRun,
  },

  "hook.list": {
    params: object({}, { bot: id }),
    result: object({ hooks: array(hook) }),
  },
  "hook.create": {
    params: object(
      { id, bot: id, name: label, kind: oneOf(HOOK_KINDS), prompt: text },
      { events: hookEvents, enabled: boolean, secret: hookSecret },
    ),
    result: object({ hook, path: string({ min: 1, max: 256 }), secret: nullable(string({ min: 1, max: 256 })) }),
  },
  "hook.update": {
    params: object({ id, key }, { name: label, prompt: text, enabled: boolean, events: hookEvents }),
    result: hook,
  },
  "hook.delete": {
    params: object({ id, key }),
    result: empty,
  },

  "wake.list": {
    params: object({}, { bot: id }),
    result: object({ wakes: array(wake, { max: 1000 }) }),
  },
  "wake.create": {
    params: object({ id, note: wakeNote }, { bot: id, at: timestamp, inMinutes: integer({ min: 1, max: 43_200 }) }),
    result: wake,
  },
  "wake.cancel": {
    params: object({ id, key }),
    result: empty,
  },

  "todo.list": {
    params: object({}, { date: todoDate }),
    result: object({ date: todoDate, todos: array(todo, { max: TODO_DAILY_LIMIT }) }),
  },
  "todo.add": {
    params: object({ text: todoText }, { source: todoSource }),
    result: todo,
  },
  "todo.set": {
    params: object({ id }, { done: boolean, text: todoText }),
    result: todo,
  },
  "todo.remove": {
    params: object({ id }),
    result: empty,
  },

  "env.list": {
    params: object({}, { bot: id }),
    result: object({ envs: array(object({ name: envSettingName, updatedAt: timestamp }), { max: 256 }) }),
  },
  "worker.list": {
    params: object({}, { bot: id, team: id, finishedBefore: timestamp }),
    result: object({ workers: array(worker) }),
  },
  "worker.default.list": {
    params: object({}),
    result: object({ defaults: array(workerDefault) }),
  },
  "worker.default.set": {
    params: object(
      { scope: oneOf(["workspace", "bot"]), target: string({ min: 1, max: 4096 }), key },
      { engine: workerEngine, model: workerModel },
    ),
    result: workerDefault,
  },
  "worker.default.clear": {
    params: object({ scope: oneOf(["workspace", "bot"]), target: string({ min: 1, max: 4096 }), key }),
    result: empty,
  },
  "worker.start": {
    params: workerStartParams,
    result: worker,
  },
  "worker.update": {
    params: object(
      { id, key },
      {
        status: oneOf(WORKER_STATUSES),
        title: label,
        progress: nullable(workerProgress),
        activity: nullable(string({ max: 500 })),
        links: nullable(workerLinks),
      },
    ),
    result: worker,
  },
  "worker.finish": {
    params: object({ id, key, status: oneOf(WORKER_FINISH_STATUSES) }),
    result: worker,
  },
  "worker.inbox": {
    params: object({ id }),
    result: object({ requests: array(workerRequest) }),
  },
  "worker.steer": {
    params: object({ id, key, text: workerPrompt }),
    result: empty,
  },
  "worker.stop": {
    params: object({ id, key }),
    result: empty,
  },
  "worker.rerun": {
    params: object({ id, key }, { withoutPstack: boolean }),
    result: worker,
  },
  "worker.dismiss": {
    params: object({ id, key }),
    result: worker,
  },
  "worker.switch": {
    params: object({ id, key, account: id }),
    result: worker,
  },

  "adapter.key.set": {
    params: object({ name: oneOf(ADAPTER_NAMES), apiKey: nullable(string({ min: 1, max: 4096 })) }),
    result: object({ name: oneOf(ADAPTER_NAMES), configured: boolean }),
  },

  "approval.list": {
    params: empty,
    result: object({ approvals: array(approval) }),
  },
  "approval.resolve": {
    params: object({ id, decision: oneOf(["allow-once", "deny", "send", "discard"]), key }),
    result: approval,
  },
  "approval.edit": {
    params: object({ id, arguments: jsonObject, key }),
    result: object({
      arguments: jsonObject,
      observed: nullable(jsonValue),
      preview: draftPreview,
      recipientChanged: boolean,
    }),
  },
  "eval.botTurn.request": {
    params: object({ account: id, key }),
    result: evalJob,
  },
  "eval.botTurn.decide": {
    params: object({ id, decision: oneOf(["approve", "deny"] as const), key }),
    result: evalJob,
  },
  "eval.botTurn.run": {
    params: object({ id, account: id }),
    result: evalJob,
  },
  "eval.botTurn.get": {
    params: object({ id }),
    result: evalJob,
  },
  "elicitation.list": {
    params: empty,
    result: object({ elicitations: array(elicitation) }),
  },
  "elicitation.answer": {
    params: object(
      { id, connection: connectionAddress, tool: toolName, step: id, action: elicitationAction },
      { content: jsonObject },
    ),
    result: elicitation,
  },

  "push.register": {
    params: object({ token: pushToken, environment: oneOf(PUSH_ENVIRONMENTS), topic: pushTopic, preview: boolean }),
    result: empty,
  },
  "push.unregister": {
    params: empty,
    result: empty,
  },
  "push.viewing": {
    params: object({ conversation: nullable(id) }),
    result: empty,
  },
  "push.activity": {
    params: object({ active: boolean }),
    result: empty,
  },

  "account.list": {
    params: empty,
    result: object({ accounts: array(account) }, watermark),
  },
  "account.add": {
    params: tagged("kind", {
      "api-key": object(
        { id, label, provider: oneOf(HTTP_PROVIDERS), apiKey: string({ min: 1, max: 4096 }) },
        { baseUrl: url },
      ),
      subscription: object({ id, label, engine: oneOf(AGENT_ENGINES) }),
      chatgpt: object({
        id,
        label,
        clientId: string({ min: 1, max: 256 }),
        accessToken: string({ min: 1, max: 16_384 }),
        refreshToken: string({ min: 1, max: 16_384 }),
        expiresAt: timestamp,
        scopes: array(string({ min: 1, max: 200 }), { max: 32 }),
        idToken: string({ min: 1, max: 16_384 }),
      }),
    }),
    result: account,
  },
  "account.remove": {
    params: object({ id, key }),
    result: empty,
  },
  "account.rename": {
    params: object({ id, key, label }),
    result: account,
  },
  "account.test": {
    params: object({ id }),
    result: tagged("outcome", {
      ok: object({}),
      failed: object({ error: text }),
    }),
  },
  "account.signIn": {
    params: object({ id }, { engine: signInEngine, account: id }),
    result: object({ url }, { userCode: string({ min: 1, max: 64 }), signIn: id }),
  },
  "account.signIn.code": {
    params: object({ id, code: string({ min: 1, max: 4096 }) }, { engine: signInEngine, account: id }),
    result: tagged("outcome", {
      ok: object({}),
      failed: object({ error: text }),
    }),
  },
  "account.signIn.wait": {
    params: object({ id, engine: signInEngine }),
    result: tagged("outcome", {
      ok: object({}),
      failed: object({ error: text }),
      pending: object({}),
    }),
  },
  "account.signIn.key": {
    params: object({ id, engine: signInEngine, apiKey: string({ min: 1, max: 4096 }) }),
    result: tagged("outcome", {
      ok: object({}),
      failed: object({ error: text }),
    }),
  },
  "account.signIn.cancel": {
    params: object({ id }, { engine: signInEngine, account: id }),
    result: empty,
  },

  "websearch.get": {
    params: empty,
    result: webSearchState,
  },
  "websearch.set": {
    params: tagged("provider", {
      exa: object({ apiKey: string({ min: 1, max: 4096 }) }),
      brave: object({ apiKey: string({ min: 1, max: 4096 }) }),
      tavily: object({ apiKey: string({ min: 1, max: 4096 }) }),
      google: object({ account: id }),
      searxng: object({ baseUrl: url }, { token: string({ min: 1, max: 4096 }) }),
    }),
    result: webSearchState,
  },
  "websearch.remove": {
    params: object({ provider: webSearchProviderName }),
    result: webSearchState,
  },
  "websearch.order": {
    params: object({ providers: array(webSearchProviderName, { min: 1, max: WEB_SEARCH_PROVIDERS.length }) }),
    result: webSearchState,
  },
  "web.search": {
    params: object(
      { query: string({ min: 1, max: 400 }) },
      {
        count: integer({ min: 1, max: 10 }),
        recency: oneOf(["day", "week", "month", "year"] as const),
        site: string({ min: 1, max: 253 }),
      },
    ),
    result: object({ status: oneOf(["done", "failed"] as const), text: string({ max: 100_000 }) }),
  },
  "history.search": {
    params: object({ query: string({ min: 1, max: 1000 }) }, { limit: integer({ min: 1, max: 20 }) }),
    result: object({ status: oneOf(["done", "failed"] as const), text: string({ max: 100_000 }) }),
  },

  "typesafe.get": {
    params: empty,
    result: typesafeState,
  },
  "typesafe.set": {
    params: object({ apiKey: string({ min: 1, max: 4096 }) }),
    result: typesafeState,
  },
  "typesafe.test": {
    params: empty,
    result: typesafeState,
  },
  "typesafe.remove": {
    params: empty,
    result: typesafeState,
  },

  "voice.status": {
    params: empty,
    result: voiceStatus,
  },
  "voice.stt.open": {
    params: object({ language: nullable(voiceLanguage) }),
    result: object({ session: id }),
  },
  "voice.stt.push": {
    params: object({ session: id, audio: voiceAudio }),
    result: empty,
  },
  "voice.stt.close": {
    params: object({ session: id }),
    result: sttTranscript,
  },
  "voice.stt.cancel": {
    params: object({ session: id }),
    result: empty,
  },
  "voice.tts.open": {
    params: object({ text: ttsText }),
    result: object({ session: id }),
  },
  "voice.tts.read": {
    params: object({ session: id }),
    result: ttsPiece,
  },
  "voice.tts.cancel": {
    params: object({ session: id }),
    result: empty,
  },
  "voice.gpu.set": {
    params: object({ url: nullable(url) }),
    result: voiceStatus,
  },
  "voice.external.set": {
    params: object({ url: nullable(url) }, { apiKey: nullable(voiceApiKey) }),
    result: voiceStatus,
  },
  "voice.install": {
    params: object({}, { target: voiceInstallTarget }),
    result: voiceStatus,
  },
  "voice.tts.voice.set": {
    params: object({ voice: voiceTtsVoice }),
    result: voiceStatus,
  },
  "voice.call.open": {
    params: voiceCallOpenParams,
    result: voiceCallOpenResult,
  },
  "voice.call.interrupt": {
    params: voiceCallInterruptParams,
    result: empty,
  },
  "voice.call.close": {
    params: voiceCallCloseParams,
    result: empty,
  },
  "voice.call.duplex.status": {
    params: voiceCallDuplexStatusParams,
    result: voiceCallDuplexStatusResult,
  },

  "model.list": {
    params: object({}, { account: id }),
    result: object({ accounts: array(modelList) }, watermark),
  },
  "model.refresh": {
    params: object({ key }, { account: id }),
    result: empty,
  },
  "model.apply": {
    params: modelApplyParams,
    result: modelApplyResult,
  },
  "skill.list": {
    params: empty,
    result: object({ skills: array(skillInfo) }),
  },
  "skill.evidence.list": {
    params: object({}, { conversation: id, bot: id, turn: id, limit: integer({ min: 1, max: 200 }) }),
    result: object({ evidence: array(skillEvidence) }),
  },
  "skill.reflect": {
    params: object({ key }, { bot: id }),
    result: skillRun,
  },
  "skill.proposal.list": {
    params: object({}, { status: oneOf(SKILL_PROPOSAL_STATUSES), limit: integer({ min: 1, max: 200 }) }),
    result: object({ proposals: array(skillProposal) }),
  },
  "skill.proposal.approve": {
    params: object({ id, key }),
    result: skillProposal,
  },
  "skill.proposal.reject": {
    params: object({ id, key }),
    result: skillProposal,
  },
  "skill.loop.get": {
    params: empty,
    result: skillLoop,
  },
  "skill.loop.set": {
    params: object({ key }, { enabled: boolean, judge: integer({ min: 0, max: 100 }), bot: nullable(id) }),
    result: skillLoop,
  },

  "settings.get": {
    params: empty,
    result: object(
      {
        permission: permissionMode,
        effort: nullable(effort),
        device: nullable(id),
        folder: nullable(filePath),
      },
      {
        ...watermark,
        tasks: taskModels,
        resume: boolean,
        soulApply,
        handoff: object({ default: handoffDefault }, { afterSeconds: handoffSeconds }),
        historyTokens,
        personName: nullable(personName),
        replySuggest: boolean,
        worktree: boolean,
        replyStyle: nullable(replyStyle),
        cleanup: cleanupPolicy,
        memorySync: memorySyncSettings,
        voiceDuplex: voiceDuplexSettings,
      },
    ),
  },
  "settings.update": {
    params: object(
      { key },
      {
        permission: permissionMode,
        effort: nullable(effort),
        device: nullable(id),
        folder: nullable(filePath),
        confirm: fullAccessConfirmation,
        task: taskPatch,
        image: nullable(chainEntry),
        resume: boolean,
        soulApply,
        handoff: object({}, { default: handoffDefault, afterSeconds: handoffSeconds }),
        historyTokens,
        personName: nullable(personName),
        replySuggest: boolean,
        worktree: boolean,
        cleanup: cleanupPolicyPatch,
        memorySync: memorySyncSettingsPatch,
        voiceDuplex: voiceDuplexSettingsPatch,
      },
    ),
    result: settings,
  },

  "prefs.get": {
    params: empty,
    result: object(clientPrefs.required, { ...clientPrefs.optional, ...watermark }),
  },
  "prefs.pins.set": {
    params: object({ pins: pinnedBots, key }),
    result: object({ pins: pinnedBots }),
  },
  "prefs.hidden.set": {
    params: object({ hidden: hiddenBots, key }),
    result: object({ hidden: hiddenBots }),
  },
  "prefs.teams.set": {
    params: object({ teams: botTeams, key }),
    result: object({ teams: botTeams }),
  },
  "prefs.groups.set": {
    params: object({ groups: botTeams, key }),
    result: object({ groups: botTeams }),
  },
  "prefs.appearance.set": {
    params: object({ bot: id, key }, appearanceFields),
    result: botAppearance,
  },

  "device.list": {
    params: empty,
    result: object({ devices: array(device) }, watermark),
  },
  "device.add": {
    params: tagged("kind", {
      joined: object({ name: label, key }),
      client: object({ name: label, key }),
      ssh: object({ name: label, host: string({ min: 1, max: 1024 }), key }),
    }),
    result: tagged("kind", {
      joined: object({ code: string({ min: 6, max: 64 }), expiresAt: timestamp }),
      client: object({ code: string({ min: 6, max: 64 }), expiresAt: timestamp }),
      ssh: object({ device }),
    }),
  },
  "device.rename": {
    params: object({ id, name: label, key }),
    result: device,
  },
  "device.revoke": {
    params: object({ id, key }),
    result: empty,
  },
  "machine.list": {
    params: object({}, { refresh: onlyTrue }),
    result: object({ machines: array(machine) }, watermark),
  },
  "machine.report": {
    params: object({ machineId }, { version: releaseVersion, previousSignature: base64url }),
    result: empty,
  },
  "machine.revoke": {
    params: object({ id: string({ min: 1, max: 80 }), key }),
    result: empty,
  },
  "machine.daemon.stop": {
    params: object({ id: string({ min: 1, max: 80 }), key }),
    result: empty,
  },
  "device.report": {
    params: deviceReport,
    result: empty,
  },
  "features.report": {
    params: object({}, { deviceRequests: featureList, events: featureList, version: releaseVersion }),
    result: empty,
  },
  "device.exec": {
    params: execParams,
    result: execResult,
  },
  "device.exec.skip": {
    params: object({ exec: id, key }),
    result: empty,
  },
  "pin.list": {
    params: object({}),
    result: object({ pins: array(pin) }),
  },
  "pin.set": {
    params: object({
      scope: oneOf(["workspace", "bot"]),
      target: string({ min: 1, max: 4096 }),
      device: id,
      key,
    }),
    result: pin,
  },
  "pin.clear": {
    params: object({ scope: oneOf(["workspace", "bot"]), target: string({ min: 1, max: 4096 }), key }),
    result: empty,
  },
  "agent.list": {
    params: object({}, { device: id, refresh: boolean }),
    result: object({ agents: array(agent) }, watermark),
  },
  "agent.connect": {
    params: object({ device: id, name: slug, key }),
    result: agent,
  },
  "agent.disconnect": {
    params: object({ device: id, name: slug, key }),
    result: agent,
  },
  "agent.install": {
    params: object({ name: signInEngine }),
    result: tagged("outcome", {
      ok: object({}),
      failed: object({ error: text, url }),
    }),
  },
  "agent.report": {
    params: object({
      agents: array(object({ name: slug, version: string({ min: 1, max: 80 }), signedIn: nullable(boolean) }, { identity: string({ min: 3, max: 200 }) })),
    }, { unread: array(slug) }),
    result: object({ agents: array(agent) }),
  },
  "run.list": {
    params: object({}, { device: id }),
    result: object({ runs: array(run) }, { problems: array(object({ device: id, problem: text })) }),
  },
  "run.start": {
    params: object(
      { device: id, folder: filePath, prompt: text, engine: oneOf(["claude-code", "cursor"]), key },
      { notify: boolean },
    ),
    result: object({ run }),
  },
  "run.stop": {
    params: object({ device: id, id, key }),
    result: object({ run }),
  },
  "terminal.open": {
    params: object({
      target: tagged("kind", {
        run: object({ device: id, id }),
        worker: object({ id }),
        exec: object({ id }),
      }),
      mode: oneOf(["watch", "control"]),
    }),
    result: object({ ticket: text, path: text, expiresAt: text }),
  },
  "terminal.openState": {
    params: object({
      target: tagged("kind", {
        run: object({ device: id, id }),
        worker: object({ id }),
        exec: object({ id }),
      }),
      mode: oneOf(["watch", "control"]),
    }),
    result: object({ ticket: text, path: text, expiresAt: text }),
  },
  "terminal.new": {
    params: object({ device: id, command: execCommand }, { folder: filePath }),
    result: object({ opened: oneOf(["app", "os"]) }),
  },

  "connector.list": {
    params: empty,
    result: object({ connectors: array(connector) }),
  },
  "connector.add": {
    params: object(
      { id: slug, title: label, target: connectorTarget, auth: connectorAuth },
      {
        keyFields: array(keyField, { max: 16 }),
        guidelines: string({ max: 8000 }),
        toolRules: array(toolRule, { max: CONNECTION_TOOLS_MAX }),
        trustReadOnly: boolean,
      },
    ),
    result: connector,
  },
  "connector.update": {
    params: object(
      { id: slug, key },
      {
        enabled: boolean,
        guidelines: string({ max: 8000 }),
        toolRules: array(toolRule, { max: CONNECTION_TOOLS_MAX }),
        trustReadOnly: boolean,
      },
    ),
    result: connector,
  },
  "connector.remove": {
    params: object({ id: slug, key }),
    result: empty,
  },
  "connector.propose": {
    params: object({ connector: slug }, { label: slug }),
    result: message,
  },
  "connector.call": {
    params: object({ connection: string({ min: 1, max: 200 }), tool: string({ min: 1, max: 200 }), arguments: jsonValue }),
    result: object({ status: oneOf(["done", "failed", "denied"] as const), text: string({ max: 100_000 }) }),
  },
  "connector.search": {
    params: object(
      { query: string({ min: 1, max: 1000 }) },
      { connection: string({ min: 1, max: 200 }), catalog: boolean },
    ),
    result: object({ status: oneOf(["done", "failed"] as const), text: string({ max: 100_000 }) }),
  },
  "connection.add": {
    params: object({ id, connector: slug, label: slug }, { fields: settingValues, oauth: oauthCredential }),
    result: connection,
  },
  "connection.update": {
    params: object({ id, key }, { label: slug, notes: string({ max: 8000 }), settings: settingValues, default: onlyTrue }),
    result: connection,
  },
  "connection.remove": {
    params: object({ id, key }),
    result: empty,
  },
  "connection.test": {
    params: object({ id }),
    result: tagged("outcome", {
      ok: object({ tools: count }),
      failed: object({ error: text }),
    }),
  },

  "plugin.catalog": {
    params: object({}, { query: string({ max: 200 }) }),
    result: object({ plugins: array(catalogPlugin, { max: 200 }) }),
  },
  "plugin.install": {
    params: object({ key }, { catalog: slug, folder: filePath }),
    result: object({ plugin: pluginRecord, skipped: array(pluginSkipped, { max: 32 }) }),
  },
  "plugin.remove": {
    params: object({ id: slug, key }),
    result: empty,
  },

  "primary.check": {
    params: object({ target: id, reach }),
    result: object(
      {
        blockers: array(moveBlocker, { max: 1000 }),
        notes: array(text, { max: 1000 }),
        signIns: array(moveSignIn, { max: 100 }),
        secrets: object({ carry: boolean, lost: array(text, { max: 1000 }) }),
      },
      { folders: array(moveFolder, { max: 100 }), ssh: array(moveSsh, { max: 100 }) },
    ),
  },
  "primary.move": {
    params: object({ id, target: id, reach }, { withoutSecrets: boolean }),
    result: object({ move }),
  },
  "primary.status": {
    params: empty,
    result: object({ move: nullable(move) }),
  },
  "primary.release": {
    params: object({ move: id }),
    result: object({ move }),
  },
  "primary.abandon": {
    params: object({ move: id }),
    result: object({ move }),
  },
  "import.upload.start": {
    params: object({ source: importSourceName }),
    result: object({
      ticket: string({ min: 43, max: 43, pattern: /^[A-Za-z0-9_-]+$/, message: "must be an upload ticket" }),
      path: string({ min: 1, max: 256 }),
      expiresAt: timestamp,
    }),
  },
  "import.run": {
    params: object(
      { source: importSourceName },
      { bot: id, device: id, from: filePath, export: filePath, bundle: filePath, dryRun: boolean },
    ),
    result: object({ report: text, folder: filePath }),
  },
  "import.exportSkill": {
    params: empty,
    result: object({ text }),
  },
  "designer.ensure": {
    params: empty,
    result: object({ bot, created: boolean }),
  },
  "designer.recommend": {
    params: object(
      { origin: designOrigin, key },
      {
        packs: array(object({ source: string({ min: 1, max: 50 }), device: id }), { max: 100 }),
        answers: jsonValue,
      },
    ),
    result: object({ status: oneOf(["card", "empty"] as const) }, { message }),
  },
  "designer.apply": {
    params: object(
      { message: id, key },
      { proposal: id, all: boolean, overrides: designOverrides },
    ),
    result: object({
      design: designCard,
      errors: array(object({ proposal: id, error: string({ min: 1, max: 500 }) }), { max: 3 }),
    }),
  },
  "designer.dismiss": {
    params: object({ message: id, key }, { proposal: id }),
    result: object({ design: designCard }),
  },
  "designer.sources": {
    params: empty,
    result: object({
      packs: array(
        object({ source: string({ min: 1, max: 50 }), device: id, importedAt: timestamp, projects: array(signalProject) }),
        { max: 100 },
      ),
    }),
  },
  "designer.forget": {
    params: object({}, { source: string({ min: 1, max: 50 }), device: id }),
    result: object({ removed: count }),
  },
  "designer.weekly.get": {
    params: empty,
    result: designerWeekly,
  },
  "designer.weekly.set": {
    params: object({ enabled: boolean, key }, { run: boolean }),
    result: designerWeekly,
  },
  "document.list": {
    params: empty,
    result: object({
      documents: array(documentRecord, { max: 100_000 }),
      eventSeq: seq,
      dataId: id,
      backup: object({ at: nullable(timestamp), documentSeq: seq }),
    }),
  },
  "document.create": {
    params: object(
      { id, kind: oneOf(DOCUMENT_KINDS), parent: nullable(id), position: string({ min: 1, max: 1024 }), key },
      { title: string({ max: 10_000 }), body: text, props: jsonValue, schema: jsonValue },
    ),
    result: documentRecord,
  },
  "document.sync": {
    params: object({ documents: array(object({ id, stateVector: yjsUpdate }), { max: 100 }) }),
    result: object({ documents: array(object({ id, update: yjsUpdate, stateVector: yjsUpdate }), { max: 100 }) }),
  },
  "document.push": {
    params: object({ id, update: yjsUpdate, key }, { author: string({ min: 1, max: 200 }) }),
    result: object({ seq }),
  },
  "document.open": {
    params: object({ id }),
    result: empty,
  },
  "document.close": {
    params: object({ id }),
    result: empty,
  },
  "collection.query": {
    params: object(
      { id },
      {
        view: id,
        filters: array(collectionFilter, { max: 20 }),
        sorts: array(collectionSort, { max: 8 }),
        limit: integer({ min: 1, max: 10_000 }),
        cursor: string({ min: 1, max: 8_000 }),
      },
    ),
    result: object({
      rows: array(collectionRow, { max: 10_000 }),
      groups: nullable(array(collectionGroup, { max: 500 })),
      nextCursor: nullable(string({ max: 8_000 })),
    }),
  },
  "document.search": {
    params: object({ query: string({ min: 1, max: 1000 }) }, { limit: integer({ min: 1, max: 100 }), within: id }),
    result: object({
      documents: array(
        object({
          id,
          title: string({ max: 100_000 }),
          path: string({ max: 100_000 }),
          snippet: string({ max: 2000 }),
          updated: timestamp,
        }),
        { max: 100 },
      ),
    }),
  },
  "document.backlinks": {
    params: object({ id }),
    result: object({
      links: array(
        object({
          id,
          title: string({ max: 100_000 }),
          kind: oneOf(["link", "embed", "relation"] as const),
          snippet: string({ max: 2000 }),
        }),
        { max: 10_000 },
      ),
    }),
  },
  "backup.status": {
    params: empty,
    result: object({
      schedule: nullable(backupSchedule),
      warning: nullable(text),
      run: nullable(backupRun),
    }),
  },
  "backup.schedule": {
    params: object({ key }, { folder: filePath, at: backupClock, keep: integer({ min: 1, max: 1000 }), off: onlyTrue }),
    result: object({
      schedule: nullable(backupSchedule),
      warning: nullable(text),
    }),
  },
  "usage.list": {
    params: object({}, { refresh: onlyTrue }),
    result: usageList,
  },
  "usage.tokens": {
    params: object({ since: timestamp }),
    result: tokenUsage,
  },
  "media.size": {
    params: empty,
    result: object({ files: count, bytes: count }),
  },
  "document.move": {
    params: object({ id, parent: nullable(id), position: string({ min: 1, max: 1024 }), key }),
    result: documentRecord,
  },
  "document.trash": {
    params: object({ id, key }),
    result: documentRecord,
  },
  "document.restore": {
    params: object({ id, key }),
    result: documentRecord,
  },
  "document.revisions": {
    params: object({ id }),
    result: object({ revisions: array(documentRevision, { max: 10_000 }) }),
  },
  "document.revert": {
    params: object({ id, revision: id, key }),
    result: object({ seq }),
  },
  "mcp.token.list": {
    params: empty,
    result: object({ tokens: array(mcpToken, { max: 10_000 }) }),
  },
  "mcp.token.add": {
    params: object({ name: label, key }, { readOnly: onlyTrue }),
    result: object({ token: mcpTokenSecret, record: mcpToken }),
  },
  "mcp.token.remove": {
    params: object({ id, key }),
    result: empty,
  },
  "vault.status": {
    params: empty,
    result: vaultStatus,
  },
  "vault.use": {
    params: object({ path: filePath, key }, { initGit: boolean, bring: boolean }),
    result: vaultStatus,
  },
  "vault.embeddings": {
    params: object({ key, url: nullable(url) }, { model: modelId }),
    result: vaultStatus,
  },
  "vault.call": {
    params: object({ tool: vaultTool, arguments: jsonValue }, { author: label, bot: id }),
    result: object({ result: jsonValue }),
  },
  "document.import": {
    params: object(
      { key, kind: importKind, label, phase: oneOf(["open", "batch", "finish"] as const) },
      {
        documents: array(convertedDocument, { max: 50 }),
        source: importCounts,
        skipped: array(importSkip, { max: 500 }),
        missing: array(importMissing, { max: 500 }),
        attachmentFailures: array(attachmentFailure, { max: 500 }),
        externalFiles: array(externalFile, { max: 500 }),
        brokenTargets: array(string({ min: 1, max: 512 }), { max: 2000 }),
        ownerConfirmed: boolean,
      },
    ),
    result: object({
      runId: id,
      phase: string({ min: 1, max: 32 }),
      created: count,
      updated: count,
      merged: count,
      resumed: boolean,
      rootId: nullable(id),
      reportDocumentId: nullable(id),
      pass: nullable(text),
      report: nullable(text),
    }),
  },
  ...DESKTOP_METHODS,
  ...COMPUTER_METHODS,
  ...DEVICE_WORK_METHODS,
  ...INSPECT_METHODS,
} as const satisfies Record<string, { readonly params: Schema<unknown>; readonly result: Schema<unknown> }>;

export type Methods = typeof METHODS;
export type MethodName = keyof Methods;
export type Params<M extends MethodName> = Infer<Methods[M]["params"]>;
export type Result<M extends MethodName> = Infer<Methods[M]["result"]>;

export const METHOD_NAMES = Object.keys(METHODS) as MethodName[];

export function isMethodName(value: unknown): value is MethodName {
  return typeof value === "string" && Object.hasOwn(METHODS, value);
}

export const pairRequest = object(
  { code: string({ min: 6, max: 64 }), publicKey: base64url, name: label },
  { kind: oneOf(["joined", "client"]) },
);
export type PairRequest = Infer<typeof pairRequest>;

export const pairResponse = object({ device: id });
export type PairResponse = Infer<typeof pairResponse>;

export const pairFrame = object({ pair: pairRequest });
export type PairFrame = Infer<typeof pairFrame>;
export const pairFrameResult = object({ pair: pairResponse });
export type PairFrameResult = Infer<typeof pairFrameResult>;

export function helloSignedText(nonce: string): string {
  return `maru-hello-v1:${nonce}`;
}
