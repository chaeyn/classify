import { MESSAGE_ATTACHMENTS_MAX } from "./media.js";
import { RELEASE_VERSION_PATTERN } from "./release-line.js";
import {
  array,
  at,
  boolean,
  integer,
  jsonObject,
  jsonValue,
  jsonValueOf,
  nullable,
  number,
  object,
  oneOf,
  string,
  tagged,
  type Fields,
  type Infer,
  type Issue,
  type Schema,
} from "./schema.js";

export const id = string({
  min: 1,
  max: 128,
  pattern: /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
  message: "must be an id: letters, digits, and . _ : -",
});

export const idempotencyKey = id;

export const seq = integer({ min: 0 });

export const count = integer({ min: 0 });

export const timestamp = string({
  pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  message: "must be an ISO 8601 date and time",
});

export const base64url = string({
  min: 1,
  max: 1024,
  pattern: /^[A-Za-z0-9_-]+$/,
  message: "must be base64url without padding",
});

export const label = string({ min: 1, max: 200 });
export const text = string({ max: 1_000_000 });
export const filePath = string({ min: 1, max: 1024 });

export const IMPORT_SOURCES = ["claude-code", "codex", "grok-bot"] as const;
export const importSourceName = oneOf(IMPORT_SOURCES);
export type ImportSourceName = Infer<typeof importSourceName>;

export const IMPORT_STAGES = ["staging", "reading", "writing"] as const;
export const importStage = oneOf(IMPORT_STAGES);
export type ImportStage = Infer<typeof importStage>;
export const url = string({ min: 1, max: 2048, pattern: /^https?:\/\/\S+$/, message: "must be an http or https URL" });
export const modelId = string({ min: 1, max: 200 });
export const effort = string({ min: 1, max: 32 });
export const emoji = string({ min: 1, max: 32 });

export const fullAccessConfirmation = oneOf(["full-access"]);

export const PERMISSION_MODES = ["read-only", "guarded", "workspace", "full"] as const;
export const permissionMode = oneOf(PERMISSION_MODES);
export type PermissionMode = Infer<typeof permissionMode>;

export const chainEntry = object({ model: modelId }, { account: id });
export type ChainEntry = Infer<typeof chainEntry>;

export const concreteChainEntry = object({ account: id, model: modelId });
export type ConcreteChainEntry = Infer<typeof concreteChainEntry>;

export const MAX_CHAIN_ENTRIES = 9;
export const chain = array(chainEntry, { max: MAX_CHAIN_ENTRIES });

export const TASK_TIERS = ["default", "fast", "standard", "deep", "visual"] as const;
export const taskTierName = oneOf(TASK_TIERS);
export type TaskTierName = Infer<typeof taskTierName>;

export const taskTier = object({
  model: nullable(chainEntry),
  effort: nullable(effort),
  chain: array(chainEntry, { max: MAX_CHAIN_ENTRIES - 1 }),
  source: oneOf(["auto", "manual"] as const),
  change: nullable(string({ max: 500 })),
  followChat: boolean,
});
export type TaskTier = Infer<typeof taskTier>;

export const taskModels = object(
  {
    default: taskTier,
    fast: taskTier,
    standard: taskTier,
    deep: taskTier,
    visual: taskTier,
    imageTool: boolean,
  },
  { image: nullable(chainEntry) },
);
export type TaskModels = Infer<typeof taskModels>;

export const taskPatch = object(
  { tier: taskTierName },
  {
    model: nullable(chainEntry),
    effort: nullable(effort),
    chain: array(chainEntry, { max: MAX_CHAIN_ENTRIES - 1 }),
    followChat: boolean,
    reset: boolean,
  },
);
export type TaskPatch = Infer<typeof taskPatch>;

export const appearance = object(
  {},
  {
    emoji,
    color: string({ pattern: /^#[0-9A-Fa-f]{6}$/, message: "must be a #rrggbb colour" }),
    avatar: id,
    role: label,
  },
);
export type Appearance = Infer<typeof appearance>;

export const allowlist = array(string({ min: 1, max: 500 }), { max: 500 });

export const checkInMinutes = integer({ min: 15, max: 1440 });

export const APPROVAL_MINUTES_DEFAULT = 10;
export const APPROVAL_MINUTES_MAX = 60;
export const approvalMinutes = integer({ min: 1, max: APPROVAL_MINUTES_MAX });

export const HANDOFF_MODES = ["ask", "auto", "off"] as const;
export type HandoffMode = (typeof HANDOFF_MODES)[number];
export const HANDOFF_DEFAULTS = ["ask", "auto"] as const;
export type HandoffDefault = (typeof HANDOFF_DEFAULTS)[number];
export const handoffMode = oneOf(HANDOFF_MODES);
export const handoffDefault = oneOf(HANDOFF_DEFAULTS);
export const HANDOFF_SECONDS_DEFAULT = 100;
export const handoffSeconds = integer({ min: 5, max: 300 });
export const historyTokens = integer({ min: 10_000, max: 2_000_000 });
export const personName = string({ min: 1, max: 40, pattern: /^\S(?:[^\r\n]*\S)?$/, message: "must be one line without leading or trailing spaces" });
export const HANDOFF_CHOICES = ["hand", "keep"] as const;
export type HandoffChoice = (typeof HANDOFF_CHOICES)[number];
export const handoffChoice = oneOf(HANDOFF_CHOICES);

export const bot = object({
  id,
  name: label,
  appearance,
  orchestrator: boolean,
  chain,
  effort: nullable(effort),
  permission: nullable(permissionMode),
  allowlist,
  device: nullable(id),
  createdAt: timestamp,
}, { builtIn: oneOf(["designer"] as const), checkIn: nullable(checkInMinutes), tier: nullable(taskTierName), handoff: handoffMode, handoffCountdown: boolean, approvalMinutes });
export type Bot = Infer<typeof bot>;

export const CONVERSATION_KINDS = ["main", "briefing", "team", "worker", "quick", "seat"] as const;

export const QUICK_LIFETIME_MS = 24 * 60 * 60 * 1000;

export const TEAM_ROLES = ["leader", "member"] as const;
export const TEAM_MEMBER_LIMIT = 8;
export const teamMember = object({
  bot: id,
  role: oneOf(TEAM_ROLES),
});
export type TeamMember = Infer<typeof teamMember>;
export const teamMembers = array(teamMember, { min: 2, max: TEAM_MEMBER_LIMIT });
export const teamSeat = object(
  {
    bot: id,
    conversation: id,
  },
  {
    model: nullable(chainEntry),
    effort: nullable(effort),
  },
);
export type TeamSeat = Infer<typeof teamSeat>;
export const teamSeats = array(teamSeat, { max: 64 });

export const conversation = object(
  {
    id,
    bot: id,
    kind: oneOf(CONVERSATION_KINDS),
    title: nullable(label),
    model: nullable(chainEntry),
    effort: nullable(effort),
    permission: nullable(permissionMode),
    lastSeq: seq,
    readSeq: seq,
    unread: count,
  },
  {
    lastAt: nullable(timestamp),
    preview: nullable(string({ max: 200 })),
    members: teamMembers,
    seats: teamSeats,
    team: id,
    replySuggest: boolean,
  },
);
export type Conversation = Infer<typeof conversation>;

export const MODEL_APPLY_BOTS_MAX = 100;
export const MODEL_APPLY_CONVERSATIONS_MAX = 500;

export const modelApplyParams = tagged("scope", {
  bots: object(
    {
      key: idempotencyKey,
      ids: array(id, { min: 1, max: MODEL_APPLY_BOTS_MAX }),
      model: chainEntry,
      keepFallbacks: boolean,
      includesNewBotDefault: boolean,
    },
    { effort: nullable(effort) },
  ),
  overrides: object(
    {
      key: idempotencyKey,
      conversations: array(id, { min: 1, max: MODEL_APPLY_CONVERSATIONS_MAX }),
      model: nullable(chainEntry),
    },
    { effort: nullable(effort) },
  ),
});
export type ModelApplyParams = Infer<typeof modelApplyParams>;

export const modelApplyResult = tagged("scope", {
  bots: object({
    bots: array(bot, { max: MODEL_APPLY_BOTS_MAX }),
    changed: count,
    tierCleared: count,
  }),
  overrides: object({
    conversations: array(conversation, { max: MODEL_APPLY_CONVERSATIONS_MAX }),
    changed: count,
  }),
});
export type ModelApplyResult = Infer<typeof modelApplyResult>;

export const CATCH_UP_AWAY_MINUTES = 60;
export const CATCH_UP_MIN_MESSAGES = 3;
export const CATCH_UP_ITEMS_MAX = 6;
export const CATCH_UP_TEXT_MAX = 200;
export const CATCH_UP_DONE_KINDS = ["worker", "file", "note"] as const;
export const CATCH_UP_DECIDE_KINDS = ["ask", "approval", "failed", "question"] as const;
export const catchUpItem = object({
  message: id,
  kind: oneOf([...CATCH_UP_DONE_KINDS, ...CATCH_UP_DECIDE_KINDS]),
  text: string({ min: 1, max: CATCH_UP_TEXT_MAX }),
});
export type CatchUpItem = Infer<typeof catchUpItem>;
export const catchUp = object({
  after: seq,
  through: seq,
  count,
  source: oneOf(["model", "structure"] as const),
  done: array(catchUpItem, { max: CATCH_UP_ITEMS_MAX }),
  decide: array(catchUpItem, { max: CATCH_UP_ITEMS_MAX }),
});
export type CatchUp = Infer<typeof catchUp>;

export const SUGGESTION_KINDS = ["go", "choice", "instruction", "question", "thanks", "other"] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export const SUGGESTION_EVENTS = ["shown", "used", "dismissed"] as const;
export type SuggestionEvent = (typeof SUGGESTION_EVENTS)[number];
export const SUGGESTION_TEXT_MAX = 200;

export const replySuggestion = object({
  id,
  after: seq,
  text: string({ min: 1, max: SUGGESTION_TEXT_MAX }),
  cuts: array(integer({ min: 0, max: SUGGESTION_TEXT_MAX }), { min: 1, max: SUGGESTION_TEXT_MAX }),
  kind: oneOf(SUGGESTION_KINDS),
});
export type ReplySuggestion = Infer<typeof replySuggestion>;

export const REPLY_STYLE_TEXT_MAX = 600;
export const replyStyle = object({
  text: string({ min: 1, max: REPLY_STYLE_TEXT_MAX }),
  builtAt: timestamp,
  fromCount: count,
});
export type ReplyStyle = Infer<typeof replyStyle>;

export const artifactPath = string({
  min: 1,
  max: 1024,
  pattern: /^(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*(?:^|\/)\.(?:\/|$))(?!.*\\)(?!\/)[^/]+(?:\/[^/]+)*$/,
  message: "must be a relative path inside the folder",
});

export const artifactFile = object({
  path: artifactPath,
  mediaId: id,
  mimeType: string({ min: 1, max: 200 }),
  size: count,
});
export type ArtifactFile = Infer<typeof artifactFile>;

export const ARTIFACT_FILE_LIMIT = 200;

export const attachment = object(
  {
    media: id,
    name: label,
    type: string({ min: 1, max: 200 }),
    size: count,
  },
  {
    files: array(artifactFile, { min: 1, max: ARTIFACT_FILE_LIMIT }),
    document: id,
  },
);
export type Attachment = Infer<typeof attachment>;

export const MESSAGE_COMMENTS_MAX = 20;
export const COMMENT_QUOTE_MAX = 1000;
export const COMMENT_TEXT_MAX = 1000;

export const commentInput = object(
  { source: id, quote: string({ min: 1, max: COMMENT_QUOTE_MAX }) },
  { comment: string({ min: 1, max: COMMENT_TEXT_MAX }), occurrence: count },
);
export type CommentInput = Infer<typeof commentInput>;

export const messageComment = object(
  { source: id, quote: string({ min: 1, max: COMMENT_QUOTE_MAX }) },
  { comment: string({ min: 1, max: COMMENT_TEXT_MAX }), occurrence: count, author: label },
);
export type MessageComment = Infer<typeof messageComment>;

export const WORK_STEP_KINDS = [
  "shell",
  "edit",
  "read",
  "search",
  "web",
  "screen",
  "skill",
  "connector",
  "worker",
  "memory",
  "other",
] as const;
export const workStepKind = oneOf(WORK_STEP_KINDS);
export type WorkStepKind = Infer<typeof workStepKind>;
export const STEP_PURPOSE_MAX = 160;
export const STEP_IMAGES_MAX = 4;

export const stepImage = object({
  media: id,
  name: label,
  type: string({ min: 1, max: 200 }),
  size: count,
});
export type StepImage = Infer<typeof stepImage>;

export const artifactSender = tagged("kind", {
  user: object({}),
  bot: object({ id }),
});
export type ArtifactSender = Infer<typeof artifactSender>;

export const artifactListEntry = object({
  media: id,
  name: label,
  type: string({ min: 1, max: 200 }),
  size: count,
  conversation: id,
  message: id,
  sender: artifactSender,
  time: timestamp,
});
export type ArtifactListEntry = Infer<typeof artifactListEntry>;

const messageCommon = {
  id,
  conversation: id,
  seq,
  turn: nullable(id),
  createdAt: timestamp,
  replaced: boolean,
};

export const STEP_STATUSES = ["running", "done", "failed", "denied"] as const;

export const slug = string({
  min: 1,
  max: 32,
  pattern: /^[a-z0-9-]+$/,
  message: "must be a slug of lowercase letters, digits, and hyphens",
});

export const CONNECTION_STATES = [
  "loading",
  "connected",
  "needs_auth",
  "needs_permission",
  "error",
  "disabled",
] as const;
export const connectionState = oneOf(CONNECTION_STATES);
export type ConnectionState = Infer<typeof connectionState>;

export const CONNECT_REASONS = ["install", "sign-in", "permission"] as const;

export const CHOICE_KEYS = ["A", "B", "C", "D", "E", "F"] as const;
export const CHOICE_LABEL_MAX = 80;
export const choiceKey = oneOf(CHOICE_KEYS);
export type ChoiceKey = Infer<typeof choiceKey>;

const choiceQuestion = string({ min: 1, max: 500 });
const choiceLabel = string({ min: 1, max: CHOICE_LABEL_MAX });
const choiceDescription = string({ min: 1, max: 200 });

export const choiceOption = object({ key: choiceKey, label: choiceLabel }, { description: choiceDescription });
export type ChoiceOption = Infer<typeof choiceOption>;

export const choiceAnswer = tagged("by", {
  option: object({ key: choiceKey }),
  text: object({}),
});
export type ChoiceAnswer = Infer<typeof choiceAnswer>;

export const choice = object(
  { question: choiceQuestion, options: array(choiceOption, { min: 2, max: 6 }) },
  { answer: choiceAnswer },
);
export type Choice = Infer<typeof choice>;

export const choiceRequest = object({
  question: choiceQuestion,
  options: array(object({ label: choiceLabel }, { description: choiceDescription }), { min: 2, max: 6 }),
});
export type ChoiceRequest = Infer<typeof choiceRequest>;

export const RUN_COMMAND_MAX = 4000;
export const RUN_REASON_MAX = 200;

const runCommandText = string({ min: 1, max: RUN_COMMAND_MAX });
const runReasonText = string({ min: 1, max: RUN_REASON_MAX });
const runBindingText = string({
  min: 64,
  max: 64,
  pattern: /^[0-9a-f]{64}$/,
  message: "must be a sha256 hex digest",
});

export const RUN_CARD_OUTPUT_MAX = 1000;

const runFinished = object(
  { exitCode: integer({ min: 0, max: 255 }) },
  { output: string({ max: RUN_CARD_OUTPUT_MAX }), result: id },
);

export const runOutcome = tagged("by", {
  ran: runFinished,
  failed: runFinished,
  dismissed: object({}),
});
export type RunOutcome = Infer<typeof runOutcome>;

export const runCard = object(
  { command: runCommandText, reason: runReasonText, binding: runBindingText, approval: id },
  { outcome: runOutcome, device: id, exec: id },
);
export type RunCard = Infer<typeof runCard>;

export const runRequest = object({ command: runCommandText, reason: runReasonText }, { device: id });
export type RunRequest = Infer<typeof runRequest>;

export const SECRET_LABEL_MAX = 80;
export const SECRET_REASON_MAX = 200;
export const SECRET_TARGET_MAX = 300;
export const SECRET_VALUE_MAX = 16_384;

const secretLabelText = string({ min: 1, max: SECRET_LABEL_MAX });
const secretReasonText = string({ min: 1, max: SECRET_REASON_MAX });
const secretTargetText = string({
  min: 1,
  max: SECRET_TARGET_MAX,
  pattern: /^(account|connector|device|env):\S+$/,
  message:
    "must be account:<id>, account:<provider>/<id>, connector:<connector>/<label>:<field>, device:<device>:<path>, or env:<NAME>",
});

export const ENV_SETTING_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
export const envSettingName = string({
  min: 1,
  max: 64,
  pattern: ENV_SETTING_NAME_PATTERN,
  message: "must be an upper-case environment variable name such as GH_TOKEN",
});

export const SECRET_CHECKS = [
  "anthropic-key",
  "openai-key",
  "google-key",
  "xai-key",
  "openrouter-key",
  "exa-key",
  "brave-key",
  "tavily-key",
] as const;
export type SecretCheck = (typeof SECRET_CHECKS)[number];
const secretCheckKind = oneOf(SECRET_CHECKS);

export const secretOutcome = tagged("by", {
  saved: object({ last4: string({ min: 0, max: 4 }) }),
  cancelled: object({}),
  expired: object({}),
});
export type SecretOutcome = Infer<typeof secretOutcome>;

export const secretCard = object(
  { label: secretLabelText, reason: secretReasonText, target: secretTargetText, expiresAt: timestamp },
  { outcome: secretOutcome, check: secretCheckKind },
);
export type SecretCard = Infer<typeof secretCard>;

export const secretRequest = object(
  { label: secretLabelText, reason: secretReasonText, target: secretTargetText },
  { check: secretCheckKind },
);
export type SecretRequest = Infer<typeof secretRequest>;

export const WEB_SEARCH_PROVIDERS = ["exa", "brave", "tavily", "google", "searxng"] as const;
export type WebSearchProviderName = (typeof WEB_SEARCH_PROVIDERS)[number];
export const WEB_SEARCH_KEY_PROVIDERS = ["exa", "brave", "tavily"] as const;
export type WebSearchKeyProvider = (typeof WEB_SEARCH_KEY_PROVIDERS)[number];
export const webSearchProviderName = oneOf(WEB_SEARCH_PROVIDERS);

export const webSearchProvider = object(
  {
    provider: webSearchProviderName,
    ready: boolean,
    month: count,
    today: count,
    free: nullable(count),
    dailyCap: nullable(count),
  },
  { last4: string({ min: 0, max: 4 }), baseUrl: url, account: id },
);
export type WebSearchProvider = Infer<typeof webSearchProvider>;

export const webSearchState = object({ providers: array(webSearchProvider, { max: WEB_SEARCH_PROVIDERS.length }) });
export type WebSearchState = Infer<typeof webSearchState>;

export const TYPESAFE_KEY_STATUSES = ["none", "set", "invalid"] as const;
export const typesafeState = object(
  { status: oneOf(TYPESAFE_KEY_STATUSES) },
  { last4: string({ min: 4, max: 4 }), checkedAt: timestamp },
);
export type TypesafeState = Infer<typeof typesafeState>;

export const WEB_SEARCH_SUGGESTIONS_MAX = 65_536;
export const webSearchSuggestions = object({ html: string({ min: 1, max: WEB_SEARCH_SUGGESTIONS_MAX }) });
export type WebSearchSuggestions = Infer<typeof webSearchSuggestions>;

export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_PUSH_MAX_BYTES = 131_072;
export const VOICE_SESSION_MAX_BYTES = 9_600_000;
export const VOICE_TRANSCRIPT_MAX = 100_000;
export const VOICE_TTS_TEXT_MAX = 20_000;
export const VOICE_TTS_READ_MAX_BYTES = 262_144;

const voiceName = string({ min: 1, max: 64 });
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64Bytes(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function voiceAudioOf(max: number): Schema<string> {
  return {
    check: (value, path, issues) => {
      const fits =
        typeof value === "string" && value.length <= Math.ceil(max / 3) * 4 && BASE64.test(value) && base64Bytes(value) <= max;
      if (fits) return true;
      issues.push({ path, message: `must be base64 of at most ${String(max)} bytes` });
      return false;
    },
  };
}

export const voiceAudio = voiceAudioOf(VOICE_PUSH_MAX_BYTES);

export const voiceLanguage = string({ min: 2, max: 2, pattern: /^[a-z]{2}$/, message: "must be a two-letter language code" });

export const voiceEngineState = object({
  engine: voiceName,
  backend: voiceName,
  remote: boolean,
  ready: boolean,
  reason: nullable(voiceName),
});
export type VoiceEngineState = Infer<typeof voiceEngineState>;

export const VOICE_BUILTIN_PHASES = ["missing", "installing", "installed", "failed", "unsupported"] as const;
export type VoiceBuiltinPhase = (typeof VOICE_BUILTIN_PHASES)[number];

export const voiceBuiltinState = object(
  { phase: voiceName },
  { done: integer({ min: 0 }), total: integer({ min: 0 }), error: string({ min: 1, max: 500 }) },
);
export type VoiceBuiltinState = Infer<typeof voiceBuiltinState>;

export const voiceExternalState = object({ url, keySaved: boolean });
export type VoiceExternalState = Infer<typeof voiceExternalState>;

export const voiceGpuState = object({ available: boolean, name: nullable(voiceName), state: voiceBuiltinState });
export type VoiceGpuState = Infer<typeof voiceGpuState>;

export const voiceApiKey = string({ min: 1, max: 512 });

export const VOICE_TTS_VOICES = ["seoyeon", "minjun"] as const;
export type VoiceTtsVoice = (typeof VOICE_TTS_VOICES)[number];
export const voiceTtsVoice = oneOf(VOICE_TTS_VOICES);

export const VOICE_INSTALL_TARGETS = ["builtin", "gpu-tts", "duplex"] as const;
export type VoiceInstallTarget = (typeof VOICE_INSTALL_TARGETS)[number];
export const voiceInstallTarget = oneOf(VOICE_INSTALL_TARGETS);

export const voiceStatus = object(
  { stt: array(voiceEngineState, { max: 32 }) },
  {
    tts: array(voiceEngineState, { max: 32 }),
    gpuServer: nullable(url),
    builtin: voiceBuiltinState,
    external: nullable(voiceExternalState),
    notice: voiceName,
    ttsVoice: voiceName,
    gpu: voiceGpuState,
    duplex: voiceBuiltinState,
  },
);
export type VoiceStatus = Infer<typeof voiceStatus>;

export const voiceDuplexHook = array(string({ min: 1, max: 1024 }), { min: 1, max: 64 });

export const voiceDuplexSettings = object({
  acquire: nullable(voiceDuplexHook),
  health: nullable(voiceDuplexHook),
  release: nullable(voiceDuplexHook),
});
export type VoiceDuplexSettings = Infer<typeof voiceDuplexSettings>;

export const voiceDuplexSettingsPatch = object(
  {},
  {
    acquire: nullable(voiceDuplexHook),
    health: nullable(voiceDuplexHook),
    release: nullable(voiceDuplexHook),
  },
);
export type VoiceDuplexSettingsPatch = Infer<typeof voiceDuplexSettingsPatch>;

export const ttsText = string({ min: 1, max: VOICE_TTS_TEXT_MAX });

export const ttsPiece = object({
  audio: voiceAudioOf(VOICE_TTS_READ_MAX_BYTES),
  rate: integer({ min: 8_000, max: 192_000 }),
  done: boolean,
});
export type TtsPiece = Infer<typeof ttsPiece>;

export const sttTranscript = object({ text: string({ max: VOICE_TRANSCRIPT_MAX }), engine: voiceName });
export type SttTranscript = Infer<typeof sttTranscript>;

export const sttPartial = object({ session: id, text: string({ max: VOICE_TRANSCRIPT_MAX }), engine: voiceName });
export type SttPartial = Infer<typeof sttPartial>;

export const exchange = object({
  id,
  bots: array(id, { min: 2, max: 2 }),
});
export type Exchange = Infer<typeof exchange>;

export const TEAM_POST_ROLES = ["answer", "work", "read"] as const;
export type TeamPostRole = (typeof TEAM_POST_ROLES)[number];
export const TEAM_ROUTE_BACKENDS = ["jev", "leader", "rules"] as const;
export type TeamRouteBackend = (typeof TEAM_ROUTE_BACKENDS)[number];

export const teamTag = object({ conversation: id, post: id }, { role: oneOf(TEAM_POST_ROLES) });
export type TeamTag = Infer<typeof teamTag>;

export const TEAM_MEMORY_OPS = ["add", "edit", "remove", "clear"] as const;
export type TeamMemoryOp = (typeof TEAM_MEMORY_OPS)[number];
export const teamRuleDate = string({
  min: 10,
  max: 10,
  pattern: /^\d{4}-\d{2}-\d{2}$/,
  message: "must be a date",
});
export const teamMemoryRule = object({ text: string({ min: 1, max: 240 }), date: nullable(teamRuleDate) });
export type TeamMemoryRule = Infer<typeof teamMemoryRule>;
export const teamMemoryEvent = object({
  team: id,
  op: oneOf(TEAM_MEMORY_OPS),
  before: nullable(text),
  after: nullable(text),
  undone: boolean,
});
export type TeamMemoryEvent = Infer<typeof teamMemoryEvent>;

export const TEAM_ROUTING_OPS = ["learn", "add", "edit", "remove", "clear"] as const;
export type TeamRoutingOp = (typeof TEAM_ROUTING_OPS)[number];
export const teamRoutingRuleRef = object({
  about: string({ min: 1, max: 80 }),
  bot: id,
  learned: boolean,
});
export type TeamRoutingRuleRef = Infer<typeof teamRoutingRuleRef>;
export const teamRoutingEvent = object({
  team: id,
  op: oneOf(TEAM_ROUTING_OPS),
  before: array(teamRoutingRuleRef, { max: 1000 }),
  after: array(teamRoutingRuleRef, { max: 1000 }),
  undone: boolean,
});
export type TeamRoutingEvent = Infer<typeof teamRoutingEvent>;
export const teamRoutingRule = object({
  text: text,
  about: nullable(string({ min: 1, max: 2000 })),
  bot: nullable(id),
  learned: boolean,
  active: boolean,
  date: nullable(teamRuleDate),
});
export type TeamRoutingRule = Infer<typeof teamRoutingRule>;

export const MEMORY_SCOPE_KINDS = ["global", "bot", "team", "project"] as const;
export type MemoryScopeKind = (typeof MEMORY_SCOPE_KINDS)[number];
export const memoryScopeKind = oneOf(MEMORY_SCOPE_KINDS);

export const MEMORY_STATUSES = ["active", "pending_review", "superseded", "retired", "expired"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];
export const memoryStatus = oneOf(MEMORY_STATUSES);

export const MEMORY_KINDS = ["fact", "decision", "preference", "procedure", "episode"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const memoryKind = oneOf(MEMORY_KINDS);

export const MEMORY_RETENTIONS = ["durable", "standard", "volatile"] as const;
export type MemoryRetention = (typeof MEMORY_RETENTIONS)[number];
export const memoryRetention = oneOf(MEMORY_RETENTIONS);

export const MEMORY_ADMISSIONS = ["auto_safe", "manual_approved", "imported", "compaction", "consolidation"] as const;
export type MemoryAdmission = (typeof MEMORY_ADMISSIONS)[number];
export const memoryAdmission = oneOf(MEMORY_ADMISSIONS);

export const MEMORY_RETIRE_REASONS = ["no_longer_true", "superseded", "user_asked", "consolidation_undo"] as const;
export type MemoryRetireReason = (typeof MEMORY_RETIRE_REASONS)[number];
export const memoryRetireReason = oneOf(MEMORY_RETIRE_REASONS);

export const MEMORY_SUMMARY_CAP = 300;
export const MEMORY_DETAIL_CAP = 4000;
export const MEMORY_TAGS_CAP = 8;
export const MEMORY_TAG_CAP = 32;
export const MEMORY_SUBJECT_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const MEMORY_SUBJECT_MESSAGE = "must be a lowercase slug: letters, digits, and dashes, at most 48 characters";

export const memorySummary = string({ min: 1, max: MEMORY_SUMMARY_CAP });
export const memoryDetail = string({ min: 1, max: MEMORY_DETAIL_CAP });
export const memorySubject = string({ min: 1, max: 48, pattern: MEMORY_SUBJECT_RE, message: MEMORY_SUBJECT_MESSAGE });
export const memoryTag = string({ min: 1, max: MEMORY_TAG_CAP });
export const memoryTags = array(memoryTag, { max: MEMORY_TAGS_CAP });

const memoryRecordFields = {
  id,
  scopeKind: memoryScopeKind,
  scopeRef: id,
  botId: nullable(id),
  kind: memoryKind,
  subject: nullable(memorySubject),
  summary: memorySummary,
  tags: memoryTags,
  status: memoryStatus,
  retention: memoryRetention,
  admission: memoryAdmission,
  supersededBy: nullable(id),
  retireReason: nullable(memoryRetireReason),
  pinned: boolean,
  recallCount: count,
  lastRecalledAt: nullable(timestamp),
  expiresAt: nullable(timestamp),
  reviewDueAt: nullable(timestamp),
  hasDetail: boolean,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

export const memoryRecordSummary = object(memoryRecordFields);
export type MemoryRecordSummary = Infer<typeof memoryRecordSummary>;

export const memoryRecord = object({
  ...memoryRecordFields,
  detail: nullable(memoryDetail),
  sourceConversationId: nullable(id),
  sourceTurnId: nullable(id),
});
export type MemoryRecord = Infer<typeof memoryRecord>;

export const memoryScopeSummary = object({
  scopeKind: memoryScopeKind,
  scopeRef: id,
  active: count,
  pendingReview: count,
  total: count,
});
export type MemoryScopeSummary = Infer<typeof memoryScopeSummary>;

export const memoryPrefetchReceiptSummary = object({
  id,
  turnId: id,
  botId: id,
  trigger: string({ min: 1, max: 32 }),
  selected: count,
  rendered: count,
  createdAt: timestamp,
});
export type MemoryPrefetchReceiptSummary = Infer<typeof memoryPrefetchReceiptSummary>;

export const MEMORY_EXTERNAL_KINDS = ["aside", "obsidian", "folder", "file"] as const;
export type MemoryExternalKind = (typeof MEMORY_EXTERNAL_KINDS)[number];
export const memoryExternalKind = oneOf(MEMORY_EXTERNAL_KINDS);

export const MEMORY_EXTERNAL_STATUSES = ["idle", "syncing", "error"] as const;
export type MemoryExternalStatus = (typeof MEMORY_EXTERNAL_STATUSES)[number];
export const memoryExternalStatus = oneOf(MEMORY_EXTERNAL_STATUSES);

export const memoryExternalSource = object({
  id,
  kind: memoryExternalKind,
  label: string({ min: 1, max: 128 }),
  deviceId: id,
  rootPath: string({ min: 1, max: 4096 }),
  include: array(string({ min: 1, max: 1024 }), { max: 100 }),
  exclude: array(string({ min: 1, max: 1024 }), { max: 100 }),
  enabled: boolean,
  status: memoryExternalStatus,
  lastAttemptAt: nullable(timestamp),
  lastSyncAt: nullable(timestamp),
  lastError: nullable(string({ max: 2000 })),
  fileCount: count,
  chunkCount: count,
  blockedSecretCount: count,
  deviceOnline: boolean,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type MemoryExternalSource = Infer<typeof memoryExternalSource>;

export const memoryExternalHit = object({
  id,
  sourceId: id,
  sourceLabel: string({ min: 1, max: 128 }),
  sourceKind: memoryExternalKind,
  relPath: string({ min: 1, max: 1024 }),
  heading: string({ max: 2000 }),
  mtime: timestamp,
  excerpt: string({ max: 2000 }),
  lastSyncedAt: nullable(timestamp),
});
export type MemoryExternalHit = Infer<typeof memoryExternalHit>;

export const MEMORY_EXPORT_STATUSES = ["idle", "exporting", "error"] as const;
export type MemoryExportStatus = (typeof MEMORY_EXPORT_STATUSES)[number];
export const memoryExportStatus = oneOf(MEMORY_EXPORT_STATUSES);

export const memoryExportTarget = object({
  id,
  deviceId: id,
  rootPath: string({ min: 1, max: 4096 }),
  label: string({ min: 1, max: 128 }),
  status: memoryExportStatus,
  lastAttemptAt: nullable(timestamp),
  lastExportAt: nullable(timestamp),
  lastError: nullable(string({ max: 2000 })),
  manifestHash: nullable(string({ min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })),
  deviceOnline: boolean,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type MemoryExportTarget = Infer<typeof memoryExportTarget>;

export const MEMORY_CONSOLIDATION_RUN_STATUSES = ["completed", "skipped", "failed"] as const;
export type MemoryConsolidationRunStatus = (typeof MEMORY_CONSOLIDATION_RUN_STATUSES)[number];
export const memoryConsolidationRunStatus = oneOf(MEMORY_CONSOLIDATION_RUN_STATUSES);

export const MEMORY_CONSOLIDATION_TRIGGERS = ["schedule", "manual"] as const;
export type MemoryConsolidationTrigger = (typeof MEMORY_CONSOLIDATION_TRIGGERS)[number];
export const memoryConsolidationTrigger = oneOf(MEMORY_CONSOLIDATION_TRIGGERS);

export const MEMORY_CONSOLIDATION_OPERATIONS = ["add", "merge", "supersede", "normalize_date", "pending_supersede"] as const;
export type MemoryConsolidationOperation = (typeof MEMORY_CONSOLIDATION_OPERATIONS)[number];
export const memoryConsolidationOperation = oneOf(MEMORY_CONSOLIDATION_OPERATIONS);

export const memoryConsolidationDate = string({
  min: 10,
  max: 10,
  pattern: /^\d{4}-\d{2}-\d{2}$/,
  message: "must be a date",
});

export const memoryConsolidationRun = object(
  {
    id,
    localDate: memoryConsolidationDate,
    status: memoryConsolidationRunStatus,
    startedAt: timestamp,
    finishedAt: nullable(timestamp),
    windowStart: nullable(timestamp),
    windowEnd: nullable(timestamp),
    sourceConversationIds: array(id, { max: 10_000 }),
    reviewedRecordIds: array(id, { max: 10_000 }),
    inputTokens: count,
    outputTokens: count,
    error: nullable(string({ max: 2000 })),
    logPath: nullable(string({ max: 1024 })),
    undoneAt: nullable(timestamp),
    createdAt: timestamp,
  },
  { trigger: memoryConsolidationTrigger },
);
export type MemoryConsolidationRun = Infer<typeof memoryConsolidationRun>;

export const MEMORY_HEALTH_PROBLEM_CODES = ["index_stale", "source_error", "export_error"] as const;
export type MemoryHealthProblemCode = (typeof MEMORY_HEALTH_PROBLEM_CODES)[number];

export const memoryHealthProblem = object({
  code: oneOf(MEMORY_HEALTH_PROBLEM_CODES),
  count,
});
export type MemoryHealthProblem = Infer<typeof memoryHealthProblem>;

export const memoryHealth = object({
  ok: boolean,
  problems: array(memoryHealthProblem, { max: 8 }),
});
export type MemoryHealth = Infer<typeof memoryHealth>;

export const memoryTreeScope = object({
  scopeKind: memoryScopeKind,
  scopeRef: id,
  active: count,
  pendingReview: count,
  archived: count,
  byKind: object({
    fact: count,
    decision: count,
    preference: count,
    procedure: count,
    episode: count,
  }),
});
export type MemoryTreeScope = Infer<typeof memoryTreeScope>;

export const MEMORY_SEARCH_STATUSES = ["active", "pending_review", "archived", "all"] as const;
export type MemorySearchStatus = (typeof MEMORY_SEARCH_STATUSES)[number];
export const memorySearchStatus = oneOf(MEMORY_SEARCH_STATUSES);

export const memoryDocumentCounts = object({
  active: count,
  pendingReview: count,
  archived: count,
});
export type MemoryDocumentCounts = Infer<typeof memoryDocumentCounts>;

export const memoryDocumentApplied = object({
  added: count,
  updated: count,
  retired: count,
});
export type MemoryDocumentApplied = Infer<typeof memoryDocumentApplied>;

export const memorySourceFile = object({
  path: string({ min: 1, max: 1024 }),
  size: integer({ min: 0, max: 1_048_576 }),
  mtime: timestamp,
  chunkCount: count,
});
export type MemorySourceFile = Infer<typeof memorySourceFile>;

export const MEMORY_PROVIDER_REASONS = ["not_installed", "device_offline", "device_unsupported"] as const;
export type MemoryProviderReason = (typeof MEMORY_PROVIDER_REASONS)[number];
export const memoryProviderReason = oneOf(MEMORY_PROVIDER_REASONS);

export const memoryProviderKind = object({
  kind: memoryExternalKind,
  available: boolean,
  version: nullable(string({ min: 1, max: 128 })),
  reason: nullable(memoryProviderReason),
});
export type MemoryProviderKind = Infer<typeof memoryProviderKind>;

export const MEMORY_HISTORY_KINDS = ["extraction", "consolidation"] as const;
export type MemoryHistoryKind = (typeof MEMORY_HISTORY_KINDS)[number];
export const memoryHistoryKind = oneOf(MEMORY_HISTORY_KINDS);

export const MEMORY_HISTORY_TRIGGERS = ["automatic", "manual"] as const;
export type MemoryHistoryTrigger = (typeof MEMORY_HISTORY_TRIGGERS)[number];
export const memoryHistoryTrigger = oneOf(MEMORY_HISTORY_TRIGGERS);

export const MEMORY_HISTORY_STATUSES = ["completed", "skipped", "failed"] as const;
export type MemoryHistoryStatus = (typeof MEMORY_HISTORY_STATUSES)[number];
export const memoryHistoryStatus = oneOf(MEMORY_HISTORY_STATUSES);

export const memoryHistoryChanges = object({
  added: count,
  changed: count,
  retired: count,
  pending: count,
});
export type MemoryHistoryChanges = Infer<typeof memoryHistoryChanges>;

export const memoryHistoryRun = object({
  id,
  kind: memoryHistoryKind,
  localDate: memoryConsolidationDate,
  trigger: memoryHistoryTrigger,
  status: memoryHistoryStatus,
  startedAt: timestamp,
  finishedAt: nullable(timestamp),
  durationMs: nullable(integer({ min: 0 })),
  changes: memoryHistoryChanges,
  note: nullable(string({ max: 2000 })),
  error: nullable(string({ max: 2000 })),
  undoneAt: nullable(timestamp),
  undoable: boolean,
  botId: nullable(id),
});
export type MemoryHistoryRun = Infer<typeof memoryHistoryRun>;

export const MEMORY_KEEP_DAYS_MAX = 3650;

export const memorySettings = object({
  autoGenerate: boolean,
  keepDays: nullable(integer({ min: 1, max: MEMORY_KEEP_DAYS_MAX })),
});
export type MemorySettings = Infer<typeof memorySettings>;

export const memoryAgentEndpoint = object(
  {
    stdio: object({
      command: string({ min: 1, max: 4096 }),
      args: array(string({ min: 1, max: 1024 }), { max: 16 }),
    }),
  },
  { httpUrl: nullable(string({ min: 1, max: 2048 })) },
);
export type MemoryAgentEndpoint = Infer<typeof memoryAgentEndpoint>;

export const memoryConsolidationChange = object({
  id,
  runId: nullable(id),
  seq: count,
  op: memoryConsolidationOperation,
  recordId: id,
  relatedRecordId: nullable(id),
  sourceTurnIds: array(id, { max: 1000 }),
  applied: boolean,
  beforeSummary: nullable(memorySummary),
  afterSummary: nullable(memorySummary),
  undoneAt: nullable(timestamp),
});
export type MemoryConsolidationChange = Infer<typeof memoryConsolidationChange>;

export const MEMORY_SAVE_STATUSES = ["saved", "already_remembered", "pending_review"] as const;
export type MemorySaveStatus = (typeof MEMORY_SAVE_STATUSES)[number];
export const memorySaveStatus = oneOf(MEMORY_SAVE_STATUSES);

export const MEMORY_PROVEN_STAGES = ["none", "pending", "stored", "eligible", "selected", "rendered"] as const;
export type MemoryProvenStage = (typeof MEMORY_PROVEN_STAGES)[number];
export const memoryProvenStage = oneOf(MEMORY_PROVEN_STAGES);

export const MEMORY_RECALL_SCOPES = ["global", "bot", "team", "project", "all"] as const;
export type MemoryRecallScope = (typeof MEMORY_RECALL_SCOPES)[number];
export const memoryRecallScope = oneOf(MEMORY_RECALL_SCOPES);

export const memoryWarnings = array(string({ min: 1, max: 400 }), { max: 8 });

export const teamRoute = object(
  {
    backend: oneOf(TEAM_ROUTE_BACKENDS),
    roles: array(object({ bot: id, role: oneOf(TEAM_POST_ROLES) }), { max: TEAM_MEMBER_LIMIT }),
    done: array(id, { max: TEAM_MEMBER_LIMIT }),
  },
  { corrections: array(object({ bot: id, at: timestamp }), { max: 50 }) },
);
export type TeamRoute = Infer<typeof teamRoute>;

export const TEAM_ROUTE_ATTEMPT_OUTCOMES = ["used", "unsure", "failed", "timed out"] as const;
export type TeamRouteAttemptOutcome = (typeof TEAM_ROUTE_ATTEMPT_OUTCOMES)[number];
export const MAX_TEAM_ROUTE_LOG_ROWS = 10_000;

export const teamRouteRoutingRule = object({
  about: string({ min: 1, max: 80 }),
  bot: id,
});
export type TeamRouteRoutingRule = Infer<typeof teamRouteRoutingRule>;
export const teamRouteRoutingCorrection = object(
  { post: string({ min: 1, max: 80 }), bot: id },
  { from: array(id, { max: TEAM_MEMBER_LIMIT }) },
);
export type TeamRouteRoutingCorrection = Infer<typeof teamRouteRoutingCorrection>;
export const teamRouteRouting = object({
  rules: array(teamRouteRoutingRule, { max: 20 }),
  corrections: array(teamRouteRoutingCorrection, { max: 5 }),
});
export type TeamRouteRouting = Infer<typeof teamRouteRouting>;

const teamRouteLogMember = object(
  { id, name: label, scope: text },
  {
    currentWork: text,
    lastMessage: object({ text, ago: text }),
  },
);

export const teamRouteLogContext = object(
  {
    post: text,
    leader: id,
    members: array(teamRouteLogMember, { max: TEAM_MEMBER_LIMIT }),
    named: array(id, { max: TEAM_MEMBER_LIMIT }),
    quotedAuthor: nullable(id),
    recent: array(object({ author: string({ min: 1, max: 300 }), text: string({ max: 1000 }) }), { max: 20 }),
  },
  {
    routing: teamRouteRouting,
    quotedAuthorName: nullable(string({ min: 1, max: 300 })),
    quotedText: nullable(string({ max: 1000 })),
    comments: array(
      object({
        author: nullable(label),
        authorName: nullable(label),
        quote: string({ max: COMMENT_QUOTE_MAX }),
        comment: string({ max: COMMENT_TEXT_MAX }),
      }),
      { max: MESSAGE_COMMENTS_MAX },
    ),
  },
);
export type TeamRouteLogContext = Infer<typeof teamRouteLogContext>;

export const teamRouteLogAttempt = object({
  backend: oneOf(["jev", "leader", "rules"] as const),
  model: nullable(string({ min: 1, max: 300 })),
  response: nullable(jsonValue),
  latencyMs: count,
  outcome: oneOf(TEAM_ROUTE_ATTEMPT_OUTCOMES),
  at: timestamp,
});
export type TeamRouteLogAttempt = Infer<typeof teamRouteLogAttempt>;

export const TEAM_ROUTE_CORRECTION_SOURCES = ["handoff", "reroute", "re-mention"] as const;
export type TeamRouteCorrectionSource = (typeof TEAM_ROUTE_CORRECTION_SOURCES)[number];
const onlyTrue: Schema<true> = {
  check: (value, path, issues) => {
    if (value === true) return true;
    issues.push({ path, message: "must be true" });
    return false;
  },
};
export const teamRouteLogCorrection = object(
  { bot: id, at: timestamp },
  {
    source: oneOf(TEAM_ROUTE_CORRECTION_SOURCES),
    from: array(id, { max: TEAM_MEMBER_LIMIT }),
    post: id,
    dropped: onlyTrue,
  },
);
export type TeamRouteLogCorrection = Infer<typeof teamRouteLogCorrection>;

export const teamRouteLogRow = object({
  id,
  post: id,
  conversation: id,
  createdAt: timestamp,
  updatedAt: timestamp,
  context: teamRouteLogContext,
  attempts: array(teamRouteLogAttempt, { max: 20 }),
  backend: oneOf(TEAM_ROUTE_BACKENDS),
  roles: array(object({ bot: id, role: oneOf(TEAM_POST_ROLES) }), { max: TEAM_MEMBER_LIMIT }),
  corrections: array(teamRouteLogCorrection, { max: 50 }),
});
export type TeamRouteLogRow = Infer<typeof teamRouteLogRow>;

export const TEAM_PLAN_STEP_STATES = ["waiting", "running", "done", "blocked"] as const;
export type TeamPlanStepState = (typeof TEAM_PLAN_STEP_STATES)[number];
export const TEAM_PLAN_STATES = ["running", "paused", "done", "stopped"] as const;
export type TeamPlanState = (typeof TEAM_PLAN_STATES)[number];
export const TEAM_PLAN_SOURCES = ["jev", "leader", "fallback"] as const;
export type TeamPlanSource = (typeof TEAM_PLAN_SOURCES)[number];

export const teamPlanStep = object(
  {
    id,
    bot: id,
    task: text,
    after: array(id, { max: 6 }),
    state: oneOf(TEAM_PLAN_STEP_STATES),
  },
  {
    result: text,
    error: text,
    turn: id,
    conversation: id,
    message: id,
    attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }),
    resume: text,
  },
);
export type TeamPlanStep = Infer<typeof teamPlanStep>;

export const teamPlan = object(
  {
    answerer: id,
    state: oneOf(TEAM_PLAN_STATES),
    source: oneOf(TEAM_PLAN_SOURCES),
    steps: array(teamPlanStep, { min: 1, max: 6 }),
  },
  {
    reportTurn: id,
    reportMessage: id,
    askTurn: id,
    asked: boolean,
    pausedAt: timestamp,
  },
);
export type TeamPlan = Infer<typeof teamPlan>;

export const handoffBrief = object({ bot: id, name: label, conversation: id }, { brief: text });
export type HandoffBrief = Infer<typeof handoffBrief>;

export const handoffLink = object({ bot: id, name: label, conversation: id });
export type HandoffLink = Infer<typeof handoffLink>;

export const ROUTE_PART_STATES = ["offered", "handed", "kept", "undone"] as const;
export type RoutePartState = (typeof ROUTE_PART_STATES)[number];
export const ROUTE_TOPIC_MAX = 60;
export const routePart = object(
  { bot: id, name: label, topic: string({ min: 1, max: ROUTE_TOPIC_MAX }), reason: string({ max: 300 }), state: oneOf(ROUTE_PART_STATES) },
  { conversation: id, replied: boolean },
);
export type RoutePart = Infer<typeof routePart>;
export const handoffRoute = object(
  { message: id, mode: handoffDefault, parts: array(routePart, { min: 1, max: 8 }) },
  { recommendation: handoffChoice, seconds: handoffSeconds, expiresAt: timestamp },
);
export type HandoffRoute = Infer<typeof handoffRoute>;

export const SOUL_SECTIONS = ["role", "in-scope", "out-of-scope", "ongoing-work", "how-i-work", "outputs"] as const;
export type SoulSection = (typeof SOUL_SECTIONS)[number];
export const SOUL_HEADINGS: Readonly<Record<SoulSection, string>> = {
  role: "Role",
  "in-scope": "In scope",
  "out-of-scope": "Out of scope",
  "ongoing-work": "Ongoing work",
  "how-i-work": "How I work",
  outputs: "Where my outputs live",
};
export const SOUL_CAP = 4096;
export const SOUL_SOURCES = ["bot", "compaction", "designer", "draft", "import", "revert", "outside"] as const;
export const SOUL_STATUSES = ["pending", "applied", "rejected", "reverted"] as const;
export const SOUL_APPLY_MODES = ["auto", "approve"] as const;
export type SoulApply = (typeof SOUL_APPLY_MODES)[number];
export const soulSection = oneOf(SOUL_SECTIONS);
export const soulApply = oneOf(SOUL_APPLY_MODES);
export const soulText = string({ max: SOUL_CAP });
export const soulChange = object({
  id,
  bot: id,
  section: soulSection,
  before: text,
  after: text,
  source: oneOf(SOUL_SOURCES),
  status: oneOf(SOUL_STATUSES),
  turn: nullable(id),
  createdAt: timestamp,
  decidedAt: nullable(timestamp),
});
export type SoulChange = Infer<typeof soulChange>;
export const soulSections = object({
  role: text,
  "in-scope": text,
  "out-of-scope": text,
  "ongoing-work": text,
  "how-i-work": text,
  outputs: text,
});
export type SoulSections = Infer<typeof soulSections>;
export const soul = object({ text, sections: soulSections, extra: text, bytes: count, cap: count });
export type Soul = Infer<typeof soul>;
export const soulEvent = object({ bot: id, change: id, section: soulSection, status: oneOf(SOUL_STATUSES) });
export type SoulEvent = Infer<typeof soulEvent>;

const clockTime = object({
  hour: integer({ min: 0, max: 23 }),
  minute: integer({ min: 0, max: 59 }),
});

function uniqueValues<T>(
  items: Schema<readonly T[]>,
  key: (value: T) => number,
  message: string,
): Schema<readonly T[]> {
  return {
    check: (value, path, issues, fields) => {
      if (!items.check(value, path, issues, fields)) return false;
      const seen = new Set<number>();
      for (const entry of value as readonly T[]) {
        const stamp = key(entry);
        if (seen.has(stamp)) {
          issues.push({ path, message });
          return false;
        }
        seen.add(stamp);
      }
      return true;
    },
  };
}

const weekdays = uniqueValues(
  array(integer({ min: 0, max: 6 }), { min: 1, max: 7 }),
  (day) => day,
  "must list each day once",
);

const clockTimes = uniqueValues(
  array(clockTime, { min: 1, max: 24 }),
  (time) => time.hour * 60 + time.minute,
  "must list each time once",
);

const timeZoneName = string({ min: 1, max: 64 });

const timeZone: Schema<string> = {
  check: (value, path, issues) => {
    if (!timeZoneName.check(value, path, issues)) return false;
    try {
      Intl.DateTimeFormat("en-US", { timeZone: value as string });
      return true;
    } catch {
      issues.push({ path, message: "must be an IANA time zone" });
      return false;
    }
  },
};

export const schedule = tagged("kind", {
  weekly: object({ days: weekdays, times: clockTimes, tz: timeZone }),
  every: object({ minutes: integer({ min: 1, max: 10080 }) }),
  once: object({ at: timestamp }),
});
export type Schedule = Infer<typeof schedule>;

export const DESIGN_ORIGINS = ["onboarding", "import", "chat", "weekly"] as const;
export const designOrigin = oneOf(DESIGN_ORIGINS);
export type DesignOrigin = (typeof DESIGN_ORIGINS)[number];
export const designRoutine = object({ name: label, schedule });
export type DesignRoutine = Infer<typeof designRoutine>;
export const designProposal = object(
  {
    id,
    kind: oneOf(["new", "existing", "finding"] as const),
    state: oneOf(["proposed", "created", "added", "applied", "skipped", "error"] as const),
    name: label,
    template: slug,
    job: string({ min: 1, max: 1000 }),
    notDo: array(string({ min: 1, max: 300 }), { max: 3 }),
    teamNames: array(label, { max: 20 }),
    projectKeys: array(string({ min: 1, max: 200 }), { max: 10 }),
    reasons: array(string({ min: 1, max: 500 }), { min: 3, max: 3 }),
    skills: array(slug, { max: 100 }),
    connectors: array(slug, { max: 50 }),
    routine: nullable(designRoutine),
  },
  {
    existingBotId: id,
    createdBotId: id,
    error: string({ min: 1, max: 500 }),
    howIWork: array(string({ min: 1, max: 300 }), { max: 10 }),
  },
);
export type DesignProposal = Infer<typeof designProposal>;
export const designCard = object({
  origin: designOrigin,
  packs: array(object({ source: string({ min: 1, max: 50 }), device: id }), { max: 100 }),
  proposals: array(designProposal, { max: 3 }),
});
export type DesignCard = Infer<typeof designCard>;
export const designOverrides = object(
  {},
  {
    name: label,
    job: string({ min: 1, max: 1000 }),
    notDo: array(string({ min: 1, max: 300 }), { max: 3 }),
    connectors: array(slug, { max: 50 }),
    routine: nullable(designRoutine),
    model: nullable(chainEntry),
  },
);
export type DesignOverrides = Infer<typeof designOverrides>;
export interface DesignAnswers {
  readonly help?: string;
  readonly apps?: readonly string[];
  readonly reach?: "maru" | "notification" | "drafts";
  readonly never?: string;
}

export const VOICE_CALL_RECAP_ROLES = ["user", "assistant"] as const;
export type VoiceCallRecapRole = (typeof VOICE_CALL_RECAP_ROLES)[number];
export const voiceCallRecapTurn = object(
  { role: oneOf(VOICE_CALL_RECAP_ROLES), text },
  { at: integer({ min: 0 }) },
);
export type VoiceCallRecapTurn = Infer<typeof voiceCallRecapTurn>;
export const voiceCallRecap = object({
  callId: id,
  startedAt: timestamp,
  endedAt: timestamp,
  durationSeconds: integer({ min: 0 }),
  durationMs: integer({ min: 0 }),
  transcript: array(voiceCallRecapTurn, { max: 10_000 }),
});
export type VoiceCallRecap = Infer<typeof voiceCallRecap>;

export const message = tagged("kind", {
  user: object(
    { ...messageCommon, text, attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }) },
    {
      replyTo: id,
      comments: array(messageComment, { max: MESSAGE_COMMENTS_MAX }),
      exchange,
      team: teamTag,
      teamRoute,
      teamPlan,
      planInput: boolean,
      runResult: id,
    },
  ),
  assistant: object(
    {
      ...messageCommon,
      text,
      post: oneOf(["reply", "progress", "file"]),
      attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }),
      model: nullable(chainEntry),
    },
    { forUser: boolean, choice, design: designCard, exchange, team: teamTag, planStep: id, run: runCard, secret: secretCard, routine: id, routineName: label, voiceCall: voiceCallRecap },
  ),
  step: object(
    {
      ...messageCommon,
      tool: label,
      status: oneOf(STEP_STATUSES),
      summary: text,
      narration: nullable(text),
    },
    {
      worker: id,
      exchange,
      team: teamTag,
      arguments: text,
      result: text,
      suggestions: webSearchSuggestions,
      stepKind: workStepKind,
      purpose: string({ min: 1, max: STEP_PURPOSE_MAX }),
      images: array(stepImage, { max: STEP_IMAGES_MAX }),
    },
  ),
  event: object(
    { ...messageCommon, type: label, text },
    { from: id, to: id, exchange, team: teamTag, handoff: handoffBrief, forUser: boolean, soul: soulEvent, route: handoffRoute, routine: id, routineName: label, teamMemory: teamMemoryEvent, teamRouting: teamRoutingEvent },
  ),
  card: object(
    { ...messageCommon, text, routine: nullable(id) },
    { routineName: label, error: object({ code: label, message: text }), exchange, team: teamTag, link: handoffLink },
  ),
  connect: object(
    {
      ...messageCommon,
      text,
      plugin: nullable(slug),
      connector: nullable(slug),
      label: nullable(slug),
      reason: oneOf(CONNECT_REASONS),
      state: connectionState,
    },
    { exchange, team: teamTag },
  ),
}, object({ kind: string({ min: 1, max: 100 }), ...messageCommon }));
export type Message = Infer<typeof message>;

export function isNewerMessage(row: Message): boolean {
  return !Object.hasOwn(message.variants, row.kind);
}

export const TURN_TRIGGERS = ["user", "worker", "bot", "routine", "retry", "connect", "wake", "resume", "worker-stream"] as const;
export const TURN_STATES = ["queued", "running", "done", "error", "stopped", "interrupted"] as const;

export const attempt = object({
  account: id,
  accountLabel: label,
  model: modelId,
  outcome: oneOf(["answered", "failed", "skipped"]),
  error: nullable(text),
});
export type Attempt = Infer<typeof attempt>;

export const turnUsage = object({
  input: count,
  cacheRead: nullable(count),
  cacheWrite: nullable(count),
  output: count,
  reports: integer({ min: 1 }),
});
export type TurnUsage = Infer<typeof turnUsage>;

export const turn = object(
  {
    id,
    conversation: id,
    trigger: oneOf(TURN_TRIGGERS),
    state: oneOf(TURN_STATES),
    status: nullable(label),
    attempts: array(attempt, { max: 100 }),
    partial: nullable(object({ message: id, text })),
    startedAt: timestamp,
    endedAt: nullable(timestamp),
  },
  { position: integer({ min: 1 }), usage: nullable(turnUsage) },
);
export type Turn = Infer<typeof turn>;

export const queuedItem = object(
  {
    turn: id,
    message: id,
    text,
    attachments: array(attachment, { max: MESSAGE_ATTACHMENTS_MAX }),
    createdAt: timestamp,
    editedAt: nullable(timestamp),
    position: count,
  },
  { waitingFor: id },
);
export type QueuedItem = Infer<typeof queuedItem>;

const approvalFields = {
  id,
  bot: id,
  conversation: nullable(id),
  tool: label,
  summary: text,
  detail: text,
  createdAt: timestamp,
  expiresAt: timestamp,
  state: oneOf(["pending", "allowed", "denied", "expired"]),
  decidedBy: nullable(id),
  decidedAt: nullable(timestamp),
};

const previewText = string({ max: 4000 });

export const connectionAddress = string({
  min: 3,
  max: 65,
  pattern: /^[a-z0-9-]{1,32}\/[a-z0-9-]{1,32}$/,
  message: "must be a connector address",
});

export const draftPreview = tagged("form", {
  mapped: object({
    address: connectionAddress,
    to: nullable(previewText),
    subject: nullable(previewText),
    body: nullable(previewText),
    attachments: array(previewText, { max: 20 }),
  }),
  table: object(
    {
      address: connectionAddress,
      rows: array(object({ name: string({ min: 1, max: 128 }), value: previewText }), { max: 64 }),
    },
    { observed: nullable(previewText) },
  ),
});
export type DraftPreview = Infer<typeof draftPreview>;

export const approval = tagged("kind", {
  ask: object(approvalFields),
  draft: object(
    { ...approvalFields, preview: draftPreview },
    { previewOnly: boolean, edited: boolean, observed: jsonValue },
  ),
  run: object({ ...approvalFields, command: runCommandText, binding: runBindingText }),
});
export type Approval = Infer<typeof approval>;

export const EVAL_JOB_STATES = ["pending", "approved", "denied", "expired", "running", "completed", "stopped", "failed", "interrupted"] as const;

export const EVAL_GUIDE_IDS = ["how", "why", "architect", "reframe", "sharpen", "figure-it-out", "interrogate", "blast-radius", "tdd"] as const;
export type EvalGuideId = (typeof EVAL_GUIDE_IDS)[number];
export const evalGuideId = oneOf(EVAL_GUIDE_IDS);
export const evalSha256 = string({ min: 64, max: 64, pattern: /^[a-f0-9]{64}$/, message: "must be a lowercase SHA-256 digest" });
export const evalStopReason = string({ min: 1, max: 64, pattern: /^[a-z0-9-]+$/, message: "must be a stop reason" });

export const evalJobUsage = object({
  input: count,
  output: count,
  cacheRead: nullable(count),
  cacheWrite: nullable(count),
  costUsd: nullable(number({ min: 0 })),
});
export type EvalJobUsage = Infer<typeof evalJobUsage>;

export const evalJobCaseScore = object({
  id,
  group: label,
  correct: count,
  trials: count,
  guides: array(evalGuideId, { max: EVAL_GUIDE_IDS.length }),
});
export type EvalJobCaseScore = Infer<typeof evalJobCaseScore>;

export const evalJobGroupScore = object({
  group: label,
  cases: count,
  correct: count,
  trials: count,
});
export type EvalJobGroupScore = Infer<typeof evalJobGroupScore>;

export const evalJobCondition = object({
  condition: oneOf(["baseline", "candidate"] as const),
  revision: label,
  fixturesSha256: evalSha256,
  cases: count,
  correct: count,
  trials: count,
  groups: array(evalJobGroupScore, { max: 64 }),
  caseScores: array(evalJobCaseScore, { max: 200 }),
  guideIdentifiers: array(evalGuideId, { max: EVAL_GUIDE_IDS.length }),
  usage: evalJobUsage,
});
export type EvalJobCondition = Infer<typeof evalJobCondition>;

export const evalJobResult = object({
  provider: label,
  model: modelId,
  purpose: label,
  conditions: array(evalJobCondition, { min: 2, max: 2 }),
  guideIdentifiers: array(evalGuideId, { max: EVAL_GUIDE_IDS.length }),
  usage: evalJobUsage,
});
export type EvalJobResult = Infer<typeof evalJobResult>;

export const evalJobBudget = object({
  trials: count,
  steps: count,
  stepsPerTrial: count,
  probes: count,
});
export type EvalJobBudget = Infer<typeof evalJobBudget>;

export const evalJobProgress = object({
  trialsUsed: count,
  stepsUsed: count,
  probesUsed: count,
  authQuotaFailures: count,
});
export type EvalJobProgress = Infer<typeof evalJobProgress>;

export const evalJob = object({
  id,
  state: oneOf(EVAL_JOB_STATES),
  createdAt: timestamp,
  expiresAt: timestamp,
  decidedBy: nullable(label),
  decidedAt: nullable(timestamp),
  startedAt: nullable(timestamp),
  finishedAt: nullable(timestamp),
  stopReason: nullable(evalStopReason),
  purpose: label,
  principal: label,
  account: id,
  provider: label,
  model: modelId,
  destination: url,
  baselineRevision: label,
  baselineSha256: evalSha256,
  candidateRevision: label,
  candidateSha256: evalSha256,
  scoringRevision: label,
  pstackVersion: label,
  pstackSha256: evalSha256,
  budget: evalJobBudget,
  progress: evalJobProgress,
  result: nullable(evalJobResult),
});
export type EvalJob = Infer<typeof evalJob>;

export const HTTP_PROVIDERS =["anthropic", "openai", "google", "xai", "openrouter", "openai-compatible"] as const;
export const AGENT_ENGINES = ["claude", "codex", "antigravity", "grok"] as const;
export const SIGN_IN_ENGINES = ["claude", "codex", "copilot", "auggie", "kiro", "grok", "antigravity", "qwen", "opencode", "pi"] as const;
export type SignInEngineName = (typeof SIGN_IN_ENGINES)[number];
export const ENGINE_ALIASES = { cursor: "grok" } as const;
export type EngineAlias = keyof typeof ENGINE_ALIASES;
export const signInEngine = oneOf<SignInEngineName | EngineAlias>([...SIGN_IN_ENGINES, "cursor"]);
export function engineName<T extends string>(name: T): Exclude<T, EngineAlias> | (typeof ENGINE_ALIASES)[EngineAlias] {
  return (name === "cursor" ? ENGINE_ALIASES.cursor : name) as Exclude<T, EngineAlias>;
}
export const SIGN_IN_PHASES = ["preparing", "downloading", "waiting-for-code", "waiting-for-browser", "verifying", "done", "failed"] as const;
export type SignInPhase = (typeof SIGN_IN_PHASES)[number];
export const API_KEY_STATUSES = ["ok", "needs-sign-in", "unusable", "unknown"] as const;
export const CHATGPT_STATUSES = ["signed-out", "signed-in", "needs-sign-in", "plan-sharing-not-granted", "usage-limit-reached"] as const;
export const SUBSCRIPTION_STATUSES = ["signed-out", "signed-in", "needs-sign-in", "usage-limit-reached"] as const;
export const ACCOUNT_STATUSES = [
  "ok",
  "needs-sign-in",
  "unusable",
  "unknown",
  "signed-out",
  "signed-in",
  "plan-sharing-not-granted",
  "usage-limit-reached",
] as const;

const accountCommon = {
  id,
  label,
  skipUntil: nullable(timestamp),
  error: nullable(text),
};

export const MAX_USAGE_WINDOWS = 8;

export const usageWindow = object({
  id: slug,
  label,
  usedPercent: number({ min: 0, max: 100 }),
  resetsAt: nullable(timestamp),
});
export type UsageWindow = Infer<typeof usageWindow>;

export const accountUsage = object({
  windows: array(usageWindow, { min: 1, max: MAX_USAGE_WINDOWS }),
  updatedAt: timestamp,
});
export type AccountUsage = Infer<typeof accountUsage>;

const accountOptional = { usage: nullable(accountUsage), identity: string({ min: 3, max: 200 }) };

export const account = tagged("kind", {
  "api-key": object(
    { ...accountCommon, status: oneOf(API_KEY_STATUSES), provider: oneOf(HTTP_PROVIDERS), baseUrl: nullable(url) },
    accountOptional,
  ),
  subscription: object({ ...accountCommon, status: oneOf(SUBSCRIPTION_STATUSES), engine: oneOf(AGENT_ENGINES) }, accountOptional),
  chatgpt: object({ ...accountCommon, status: oneOf(CHATGPT_STATUSES), clientId: string({ min: 1, max: 256 }) }, accountOptional),
});
export type Account = Infer<typeof account>;

export const modelPricing = object({
  input: number({ min: 0 }),
  output: number({ min: 0 }),
});
export type ModelPricing = Infer<typeof modelPricing>;

export const MODEL_DESCRIPTION_MAX = 500;

export const modelInfo = object(
  {
    id: modelId,
    label: nullable(label),
    efforts: array(effort, { max: 16 }),
    contextWindow: nullable(integer({ min: 1 })),
    images: boolean,
  },
  {
    name: label,
    status: oneOf(["current", "legacy"]),
    isNew: boolean,
    pricing: nullable(modelPricing),
    tools: boolean,
    family: label,
    description: string({ min: 1, max: MODEL_DESCRIPTION_MAX }),
    releasedAt: timestamp,
  },
);
export type ModelInfo = Infer<typeof modelInfo>;

const modelListCommon = {
  account: id,
  models: array(modelInfo, { max: 2000 }),
  builtIn: boolean,
  fetchedAt: nullable(timestamp),
};

export const modelList = tagged("state", {
  fresh: object(modelListCommon),
  refreshing: object(modelListCommon),
  stale: object({ ...modelListCommon, reason: text }),
  failed: object({ ...modelListCommon, error: text }),
});
export type ModelList = Infer<typeof modelList>;

export const cleanupPolicy = object({
  cacheMaxAgeDays: integer({ min: 1, max: 3650 }),
  cacheMaxBytes: integer({ min: 0, max: 1_000_000_000_000_000 }),
  logsMaxAgeDays: integer({ min: 1, max: 3650 }),
  logsMaxBytes: integer({ min: 0, max: 1_000_000_000_000_000 }),
  episodicRetentionDays: nullable(integer({ min: 1, max: 3650 })),
});
export type CleanupPolicy = Infer<typeof cleanupPolicy>;

export const cleanupPolicyPatch = object(
  {},
  {
    cacheMaxAgeDays: integer({ min: 1, max: 3650 }),
    cacheMaxBytes: integer({ min: 0, max: 1_000_000_000_000_000 }),
    logsMaxAgeDays: integer({ min: 1, max: 3650 }),
    logsMaxBytes: integer({ min: 0, max: 1_000_000_000_000_000 }),
    episodicRetentionDays: nullable(integer({ min: 1, max: 3650 })),
  },
);
export type CleanupPolicyPatch = Infer<typeof cleanupPolicyPatch>;

export const memorySyncSettings = object({
  asideSync: boolean,
  dailyConsolidation: boolean,
});
export type MemorySyncSettings = Infer<typeof memorySyncSettings>;

export const memorySyncSettingsPatch = object(
  {},
  {
    asideSync: boolean,
    dailyConsolidation: boolean,
  },
);
export type MemorySyncSettingsPatch = Infer<typeof memorySyncSettingsPatch>;

export const settings = object(
  {
    permission: permissionMode,
    effort: nullable(effort),
    device: nullable(id),
    folder: nullable(filePath),
  },
  { tasks: taskModels, resume: boolean, soulApply, handoff: object({ default: handoffDefault }, { afterSeconds: handoffSeconds }), historyTokens, personName: nullable(personName), replySuggest: boolean, worktree: boolean, replyStyle: nullable(replyStyle), cleanup: cleanupPolicy, memorySync: memorySyncSettings, voiceDuplex: voiceDuplexSettings },
);
export type Settings = Infer<typeof settings>;

export const releaseVersion = string({
  min: 5,
  max: 80,
  pattern: RELEASE_VERSION_PATTERN,
  message: "must be a release version",
});

const deviceOptional = { version: releaseVersion };

export const DEVICE_KINDS = ["primary", "joined", "ssh", "client"] as const;

const sshHost = string({ min: 1, max: 1024 });

const deviceFields = {
  id,
  name: label,
  pairedAt: nullable(timestamp),
  lastSeenAt: nullable(timestamp),
  revoked: boolean,
};



export const DEVICE_STATES = ["online", "offline"] as const;

export const MAX_CAPACITY_GPUS = 8;

export const deviceGpu = object({
  name: nullable(string({ min: 1, max: 120 })),
  utilizationPct: number({ min: 0, max: 100 }),
  memoryTotalBytes: count,
  memoryUsedBytes: count,
});
export type DeviceGpu = Infer<typeof deviceGpu>;

export const deviceStorage = object({
  totalBytes: count,
  freeBytes: count,
});
export type DeviceStorage = Infer<typeof deviceStorage>;

const deviceReadingFields = {
  cores: integer({ min: 1, max: 65_536 }),
  load: number({ min: 0, max: 1_000_000 }),
  totalMemory: count,
  freeMemory: count,
};

const deviceReadingOptional = {
  gpus: array(deviceGpu, { max: MAX_CAPACITY_GPUS }),
  storage: deviceStorage,
};

export const deviceReading = object(deviceReadingFields, deviceReadingOptional);
export type DeviceReading = Infer<typeof deviceReading>;

export const deviceReport = object({ ...deviceReading.required, workers: count }, deviceReadingOptional);
export type DeviceReport = Infer<typeof deviceReport>;

export const deviceCapacity = object(
  { ...deviceReading.required, workers: count, reportedAt: timestamp },
  deviceReadingOptional,
);
export type DeviceCapacity = Infer<typeof deviceCapacity>;

const deviceStatus = { state: oneOf(DEVICE_STATES), capacity: deviceCapacity };

export const device = tagged("kind", {
  primary: object(deviceFields, { ...deviceStatus, ...deviceOptional }),
  joined: object(deviceFields, { ...deviceStatus, ...deviceOptional }),
  client: object(deviceFields, { ...deviceStatus, ...deviceOptional }),
  ssh: object({ ...deviceFields, sshAlias: sshHost }, { ...deviceStatus, ...deviceOptional }),
});
export type Device = Infer<typeof device>;
export type DeviceState = (typeof DEVICE_STATES)[number];

export const machineId = string({ min: 64, max: 64, pattern: /^[0-9a-f]{64}$/, message: "must be a machine id" });

export const machinePart = object(
  { id, kind: oneOf(DEVICE_KINDS), lastSeenAt: nullable(timestamp) },
  { ...deviceOptional, state: oneOf(DEVICE_STATES), sshAlias: sshHost, capacity: deviceCapacity },
);
export type MachinePart = Infer<typeof machinePart>;

export const machine = object(
  {
    id: string({ min: 1, max: 80 }),
    name: label,
    merged: boolean,
    app: nullable(machinePart),
    daemon: nullable(machinePart),
  },
  { ...deviceOptional, state: oneOf(DEVICE_STATES) },
);
export type Machine = Infer<typeof machine>;

export const pin = object({
  scope: oneOf(["workspace", "bot"]),
  target: string({ min: 1, max: 4096 }),
  device: id,
});
export type Pin = Infer<typeof pin>;

export const agent = object(
  {
    device: id,
    name: slug,
    version: string({ min: 1, max: 80 }),
    signedIn: nullable(boolean),
    connected: boolean,
    checkedAt: timestamp,
  },
  { identity: string({ min: 3, max: 200 }) },
);
export type Agent = Infer<typeof agent>;

export const RUN_STATES = ["running", "succeeded", "failed", "stopped", "interrupted"] as const;
export const RUN_ENGINES = ["claude-code", "cursor"] as const;

export const run = object({
  id,
  device: id,
  name: label,
  state: oneOf(RUN_STATES),
  engine: nullable(oneOf(RUN_ENGINES)),
  startedAt: timestamp,
  endedAt: nullable(timestamp),
  live: boolean,
});
export type Run = Infer<typeof run>;

export const botFile = object({ path: filePath, size: count, modifiedAt: timestamp });
export type BotFile = Infer<typeof botFile>;

export const templateSoul = object({
  inScope: array(string({ min: 1, max: 500 }), { max: 20 }),
  outOfScope: array(string({ min: 1, max: 500 }), { max: 20 }),
  howIWork: array(string({ min: 1, max: 500 }), { max: 20 }),
});
export type TemplateSoul = Infer<typeof templateSoul>;
export const botTemplate = object({
  id: slug,
  name: label,
  role: label,
  description: label,
  instructions: text,
  starter: label,
  soul: templateSoul,
});
export type BotTemplate = Infer<typeof botTemplate>;

export const NOTICE_KINDS = ["reply", "failed", "worker", "input", "approval", "backup"] as const;

export const PUSH_ENVIRONMENTS = ["sandbox", "production"] as const;
export type PushEnvironment = (typeof PUSH_ENVIRONMENTS)[number];

export const pushToken = string({
  min: 64,
  max: 200,
  pattern: /^[0-9A-Fa-f]+$/,
  message: "must be a device token in hex",
});

export const pushTopic = string({
  min: 3,
  max: 155,
  pattern: /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/,
  message: "must be an app bundle id such as com.example.app",
});

export const backupClock = string({
  pattern: /^([01]\d|2[0-3]):[0-5]\d$/,
  message: "must be a time of day HH:MM",
});

export const backupSchedule = object({
  folder: filePath,
  at: backupClock,
  keep: integer({ min: 1, max: 1000 }),
  sameDisk: boolean,
});
export type BackupSchedule = Infer<typeof backupSchedule>;

export const backupRun = object({
  id,
  started: timestamp,
  finished: nullable(timestamp),
  file: filePath,
  size: nullable(count),
  documentSeq: nullable(seq),
  error: nullable(text),
});
export type BackupRun = Infer<typeof backupRun>;

export const CONNECTOR_AUTHS = ["oauth", "key", "none", "local"] as const;
export const connectorAuth = oneOf(CONNECTOR_AUTHS);
export type ConnectorAuth = Infer<typeof connectorAuth>;

export const TOOL_EFFECTS = ["read", "write", "send", "irreversible"] as const;
export const toolEffect = oneOf(TOOL_EFFECTS);
export type ToolEffect = Infer<typeof toolEffect>;

export const VAULT_TOOLS = [
  "search_documents",
  "read_document",
  "list_documents",
  "write_document",
  "edit_document",
  "add_to_inbox",
  "daily_note",
  "move_document",
  "delete_document",
] as const;
export const vaultTool = oneOf(VAULT_TOOLS);
export type VaultTool = Infer<typeof vaultTool>;

export const vaultRun = object(
  {
    kind: oneOf(["tidy", "lint"] as const),
    started: timestamp,
    ended: timestamp,
    seen: count,
    written: count,
    proposals: count,
    inputTokens: count,
    outputTokens: count,
  },
  { error: string({ min: 1, max: 2000 }) },
);
export type VaultRun = Infer<typeof vaultRun>;

export const vaultEmbeddings = object({ url, local: boolean, answering: boolean }, { model: modelId });
export type VaultEmbeddings = Infer<typeof vaultEmbeddings>;

export const vaultStatus = object({ path: filePath, git: boolean, notes: count }, { lastRun: vaultRun, embeddings: vaultEmbeddings });
export type VaultStatus = Infer<typeof vaultStatus>;

export const PLUGIN_SOURCES = ["catalog", "folder"] as const;
export const pluginSource = oneOf(PLUGIN_SOURCES);
export type PluginSource = Infer<typeof pluginSource>;

export const toolName = string({
  min: 1,
  max: 128,
  pattern: /^[A-Za-z0-9_-]+$/,
  message: "must be letters, digits, _ and -",
});

export const ELICITATION_ACTIONS = ["accept", "decline", "cancel"] as const;
export const elicitationAction = oneOf(ELICITATION_ACTIONS);
export type ElicitationAction = Infer<typeof elicitationAction>;

export const ELICITATION_STATES = ["pending", "accepted", "declined", "cancelled", "expired"] as const;
export const elicitationState = oneOf(ELICITATION_STATES);
export type ElicitationState = Infer<typeof elicitationState>;

export const elicitation = object(
  {
    id,
    bot: id,
    conversation: id,
    turn: id,
    step: id,
    connectionId: id,
    connector: slug,
    label: slug,
    address: connectionAddress,
    tool: toolName,
    message: text,
    requestedSchema: jsonObject,
    state: elicitationState,
    createdAt: timestamp,
    expiresAt: timestamp,
  },
  {
    decidedBy: nullable(id),
    decidedAt: nullable(timestamp),
  },
);
export type Elicitation = Infer<typeof elicitation>;

const headerOrEnvName = string({
  min: 1,
  max: 128,
  pattern: /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/,
  message: "must be a header or environment name",
});

export const keyField = object({
  id: slug,
  label,
  where: oneOf(["header", "env"]),
  name: headerOrEnvName,
  secret: boolean,
});
export type KeyField = Infer<typeof keyField>;

const uploadHost = string({
  min: 3,
  max: 253,
  pattern: /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/,
  message: "must be a lower-case host name",
});

const resultPath = string({
  min: 1,
  max: 128,
  pattern: /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/,
  message: "must be a dotted path",
});

export const uploadRoute = object({
  argument: string({ min: 1, max: 128 }),
  prepare: toolName,
  url: resultPath,
  hosts: array(uploadHost, { min: 1, max: 8 }),
});
export type UploadRoute = Infer<typeof uploadRoute>;

export const toolRule = object(
  { name: toolName, effect: toolEffect },
  {
    hidden: boolean,
    draft: object({ to: toolName, body: toolName }, { subject: toolName, attachments: toolName }),
    upload: uploadRoute,
    twoStep: boolean,
  },
);
export type ToolRule = Infer<typeof toolRule>;

export const connectorTarget = tagged("transport", {
  http: object({ url }),
  stdio: object({
    command: string({ min: 1, max: 1024 }),
    args: array(string({ min: 0, max: 1024 }), { max: 64 }),
    cwd: nullable(filePath),
  }),
});
export type ConnectorTarget = Infer<typeof connectorTarget>;

export const definitionHash = string({
  min: 64,
  max: 64,
  pattern: /^[0-9a-f]{64}$/,
  message: "must be 64 hex characters",
});

export const CONNECTION_TOOL_TITLE_MAX = 200;
export const CONNECTION_TOOL_DESCRIPTION_MAX = 8000;
export const CONNECTION_TOOL_SCHEMA_BYTES = 131_072;
export const CONNECTION_TOOLS_MAX = 500;

export const connectionTool = object(
  {
    name: toolName,
    title: string({ max: CONNECTION_TOOL_TITLE_MAX }),
    description: string({ max: CONNECTION_TOOL_DESCRIPTION_MAX }),
    inputSchema: jsonValueOf(CONNECTION_TOOL_SCHEMA_BYTES),
    effect: toolEffect,
    definitionHash,
  },
  { readOnlyHint: boolean, destructiveHint: boolean },
);
export type ConnectionTool = Infer<typeof connectionTool>;

export const settingValue = object({
  field: slug,
  value: string({ max: 4096 }),
});
export type SettingValue = Infer<typeof settingValue>;

export const settingValues = array(settingValue, { max: 32 });

export const OAUTH_SCOPES_MAX = 1024;
export const OAUTH_SCOPE_CHARS_MAX = 256;
const grantedScopes = array(string({ min: 1, max: OAUTH_SCOPE_CHARS_MAX }), { max: OAUTH_SCOPES_MAX });

const accountEmail = string({
  min: 3,
  max: 320,
  pattern:
    /^[a-z0-9](?:[a-z0-9._+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,
  message: "must be an email address",
});

export const oauthCredential = object(
  {
    issuer: url,
    tokenEndpoint: url,
    clientId: string({ min: 1, max: 512 }),
    accessToken: string({ min: 1, max: 16_384 }),
    refreshToken: string({ min: 1, max: 16_384 }),
    expiresAt: timestamp,
    scopes: grantedScopes,
    resource: url,
  },
  { clientSecret: string({ min: 1, max: 16_384 }), account: nullable(accountEmail) },
);
export type OAuthCredential = Infer<typeof oauthCredential>;

const boundedText = (max: number) => string({ max });

export const connection = object(
  {
    id,
    connector: slug,
    label: slug,
    state: connectionState,
    detail: nullable(boundedText(2000)),
    issuer: nullable(string({ max: 2048 })),
    clientId: nullable(string({ max: 512 })),
    scopes: grantedScopes,
    settings: settingValues,
    notes: boundedText(8000),
    tools: array(connectionTool, { max: CONNECTION_TOOLS_MAX }),
    toolsFetchedAt: nullable(timestamp),
    lastError: nullable(boundedText(2000)),
    createdAt: timestamp,
  },
  { account: nullable(accountEmail) },
);
export type Connection = Infer<typeof connection>;

export const connector = object(
  {
    id: slug,
    title: label,
    plugin: nullable(id),
    target: connectorTarget,
    auth: connectorAuth,
    keyFields: array(keyField, { max: 16 }),
    guidelines: boundedText(8000),
    toolRules: array(toolRule, { max: CONNECTION_TOOLS_MAX }),
    trustReadOnly: boolean,
    defaultConnection: nullable(id),
    enabled: boolean,
    connections: array(connection),
  },
  { icon: nullable(string({ max: 100_000 })) },
);
export type Connector = Infer<typeof connector>;

const skillName = string({
  min: 1,
  max: 64,
  pattern: /^[a-z0-9-]+$/,
  message: "must be a skill name",
});

export const pluginRecord = object({
  id: slug,
  version: string({ min: 1, max: 64 }),
  title: label,
  source: pluginSource,
  hash: definitionHash,
  installedAt: timestamp,
  skills: array(skillName, { max: 64 }),
});
export type PluginRecord = Infer<typeof pluginRecord>;

const SKIPPED_KINDS = ["hooks", "commands", "agents", "language-servers"] as const;

export const pluginSkipped = object({
  kind: oneOf(SKIPPED_KINDS),
  path: string({ min: 1, max: 256 }),
});
export type PluginSkipped = Infer<typeof pluginSkipped>;

export const PLUGIN_CATEGORIES = [
  "productivity",
  "communication",
  "design-media",
  "developer",
  "more",
  "this-mac",
] as const;
export const pluginCategory = oneOf(PLUGIN_CATEGORIES);
export type PluginCategory = Infer<typeof pluginCategory>;

const catalogKeyField = object({
  id: slug,
  label,
  secret: boolean,
});

export const catalogPart = object({
  id: slug,
  title: label,
  icon: string({ min: 1, max: 64 }),
});
export type CatalogPart = Infer<typeof catalogPart>;

export const catalogParts = array(catalogPart, { max: 16 });

export const catalogPlugin = object(
  {
    id: slug,
    title: label,
    summary: string({ min: 1, max: 500 }),
    version: string({ min: 1, max: 64 }),
    installed: boolean,
    icon: string({ min: 1, max: 64 }),
    category: pluginCategory,
    developer: string({ max: 200 }),
    website: string({ max: 2048 }),
    description: string({ max: 8000 }),
    recommended: boolean,
    skills: array(
      object({
        name: skillName,
        description: string({ max: 1000 }),
      }),
      { max: 64 },
    ),
    connectors: array(
      object({
        id: slug,
        title: label,
        auth: connectorAuth,
        keyFields: array(catalogKeyField, { max: 16 }),
      }),
      { max: 32 },
    ),
  },
  { parts: catalogParts },
);
export type CatalogPlugin = Infer<typeof catalogPlugin>;

export const signalFiles = object({
  agentFiles: array(string({ min: 1, max: 200 }), { max: 20 }),
  memoryFiles: count,
  skills: array(slug, { max: 100 }),
});
export type SignalFiles = Infer<typeof signalFiles>;
export const signalProject = object({
  key: string({ min: 1, max: 200 }),
  name: slug,
  sessions: count,
  firstAt: nullable(timestamp),
  lastAt: nullable(timestamp),
  activeWeeks: count,
  taskKinds: object({ bugfix: count, ui: count, docs: count, deploy: count, research: count }),
  tools: array(object({ name: string({ min: 1, max: 200 }), sessions: count }), { max: 12 }),
  files: signalFiles,
  schedule: nullable(schedule),
});
export type SignalProject = Infer<typeof signalProject>;

export const PRECHECK_MAX = 1000;
export const PRECHECK_SKIP_EXIT = 3;
export const precheckCommand = string({ min: 1, max: PRECHECK_MAX });

export const routine = object(
  {
    id,
    bot: id,
    name: label,
    prompt: text,
    schedule,
    enabled: boolean,
    lastRunAt: nullable(timestamp),
    nextRunAt: nullable(timestamp),
  },
  {
    lastRun: object({ at: timestamp, result: oneOf(["ok", "failed", "quiet"]) }),
    tier: nullable(taskTierName),
    precheck: nullable(precheckCommand),
  },
);
export type Routine = Infer<typeof routine>;

export const routineRun = object({
  id,
  routine: id,
  status: oneOf(["running", "done", "error", "quiet", "skipped"]),
  card: nullable(id),
  startedAt: timestamp,
  endedAt: nullable(timestamp),
});
export type RoutineRun = Infer<typeof routineRun>;

export const HOOK_KINDS = ["generic", "github", "slack"] as const;

export const hookEvent = string({
  min: 1,
  max: 100,
  pattern: /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
  message: "must be an event name: letters, digits, and . _ : -",
});

export const hookEvents = array(hookEvent, { max: 32 });

export const hookSecret = string({
  min: 16,
  max: 256,
  pattern: /^[\x21-\x7e]+$/,
  message: "must be 16 to 256 printable characters with no spaces",
});

export const hook = object(
  {
    id,
    bot: id,
    name: label,
    kind: oneOf(HOOK_KINDS),
    enabled: boolean,
    events: hookEvents,
    prompt: text,
    createdAt: timestamp,
    lastDeliveryAt: nullable(timestamp),
    deliveries: count,
    dropped: count,
  },
  { lastRun: object({ at: timestamp, result: oneOf(["ok", "failed", "quiet"]) }) },
);
export type Hook = Infer<typeof hook>;

export const WAKE_KINDS = ["follow-up", "check-in", "greeting"] as const;
export const WAKE_STATES = ["waiting", "fired", "cancelled"] as const;
export const wakeNote = string({ min: 1, max: 1000 });

export const wake = object({
  id,
  bot: id,
  conversation: id,
  kind: oneOf(WAKE_KINDS),
  dueAt: timestamp,
  note: nullable(wakeNote),
  state: oneOf(WAKE_STATES),
  turn: nullable(id),
  createdAt: timestamp,
});
export type Wake = Infer<typeof wake>;

export const TODO_SOURCES = ["home", "chat", "brief"] as const;
export const TODO_TEXT_MIN = 1;
export const TODO_TEXT_MAX = 200;
export const TODO_DAILY_LIMIT = 50;
export const todoSource = oneOf(TODO_SOURCES);
export type TodoSource = Infer<typeof todoSource>;
export const todoText = string({ min: TODO_TEXT_MIN, max: TODO_TEXT_MAX });
export const todoDate = string({
  pattern: /^\d{4}-\d{2}-\d{2}$/,
  message: "must be a YYYY-MM-DD date",
});

const todoFields = object({
  id,
  date: todoDate,
  text: todoText,
  done: boolean,
  source: todoSource,
  createdAt: timestamp,
  doneAt: nullable(timestamp),
});
export const todo = {
  ...todoFields,
  check(value: unknown, path: string, issues: Issue[], fields?: Fields): boolean {
    if (!todoFields.check(value, path, issues, fields)) return false;
    const row = value as { done: boolean; doneAt: string | null };
    if (row.done && row.doneAt === null) {
      issues.push({ path: at(path, "doneAt"), message: "a done todo needs doneAt" });
      return false;
    }
    if (!row.done && row.doneAt !== null) {
      issues.push({ path: at(path, "doneAt"), message: "an open todo has no doneAt" });
      return false;
    }
    return true;
  },
};
export type Todo = Infer<typeof todo>;

export const WORKER_KINDS = ["terminal", "local-agent", "cloud-agent", "ci", "pr", "command", "other"] as const;
export const WORKER_STATUSES = [
  "queued",
  "running",
  "waiting",
  "blocked",
  "done",
  "failed",
  "cancelled",
  "stale",
  "needs-input",
] as const;
export const WORKER_CAPABILITIES = ["steer", "stop", "rerun", "terminal", "transcript"] as const;
export const WORKER_FINISH_STATUSES = ["done", "failed", "cancelled"] as const;

export const workerEngine = string({
  min: 1,
  max: 32,
  pattern: /^[a-z0-9][a-z0-9._-]*$/,
  message: "must be an engine name",
});

export const workerPrompt = string({ min: 1, max: 8000 });
export const workerStoredPrompt = string({ min: 1, max: 12_000 });
export const workerCommand = string({ min: 1, max: 8000 });
export const WORKER_PROGRESS_MAX = 4000;

const relativeProgressFile = ((): Schema<string> => {
  return {
    check: (value, path, issues) => {
      if (typeof value !== "string") {
        issues.push({ path, message: "must be a string" });
        return false;
      }
      if (value.length < 1 || value.length > 4096) {
        issues.push({ path, message: `must be 1 to 4096 characters` });
        return false;
      }
      if (value.includes("\0") || /[\r\n]/.test(value)) {
        issues.push({ path, message: "must be a single-line relative path" });
        return false;
      }
      if (value.startsWith("/")) {
        issues.push({ path, message: "must be a relative path" });
        return false;
      }
      const stack: string[] = [];
      for (const part of value.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") {
          if (stack.length === 0) {
            issues.push({ path, message: "must stay inside the Worker folder" });
            return false;
          }
          stack.pop();
          continue;
        }
        stack.push(part);
      }
      if (stack.length === 0) {
        issues.push({ path, message: "must name a file inside the Worker folder" });
        return false;
      }
      return true;
    },
  };
})();

export const workerProgressFile = relativeProgressFile;
export const workerProgressEverySeconds = integer({ min: 1, max: 300 });
export const workerProgress = string({ max: WORKER_PROGRESS_MAX });
const workerActivity = string({ max: 500 });
const workerPlacement = string({ max: 2000 });
const workerTmux = string({ min: 1, max: 256 });

export const workerLinks = object({}, { url, prUrl: url, logPath: filePath });
export type WorkerLinks = Infer<typeof workerLinks>;

export const workerRequest = tagged("kind", {
  steer: object({ text: workerPrompt }),
  stop: object({}),
  rerun: object({}),
});
export type WorkerRequest = Infer<typeof workerRequest>;

export const ADAPTER_NAMES = ["cursor-cloud", "github"] as const;
export const adapterName = oneOf(ADAPTER_NAMES);
export type AdapterName = Infer<typeof adapterName>;

const adapterRepo = string({
  min: 3,
  max: 200,
  pattern: /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/,
  message: "must be owner/name",
});
const adapterNumber = string({ min: 1, max: 64, pattern: /^[0-9]+$/, message: "must be a number" });
const adapterEvery = integer({ min: 1, max: 3600 });

export const workerAdapter = tagged("name", {
  "cursor-cloud": object({ agentId: string({ min: 1, max: 200 }) }, { everySeconds: adapterEvery }),
  github: object({ repo: adapterRepo }, { runId: adapterNumber, pr: adapterNumber, everySeconds: adapterEvery }),
});
export type WorkerAdapter = Infer<typeof workerAdapter>;

export const workerModel = string({
  min: 1,
  max: 200,
  pattern: /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/,
  message: "must be a model id of letters, digits, and . _ : / @ -",
});

export const workerDefault = object(
  { scope: oneOf(["workspace", "bot"]), target: string({ min: 1, max: 4096 }) },
  { engine: workerEngine, model: workerModel },
);
export type WorkerDefault = Infer<typeof workerDefault>;

export const WORKER_PSTACK_STATES = ["active", "loaded", "missing", "unsupported", "disabled"] as const;
export const WORKER_PSTACK_ENTRIES = ["default", "explicit"] as const;

export const workerPstack = object(
  { state: oneOf(WORKER_PSTACK_STATES) },
  {
    version: string({ min: 1, max: 32, pattern: /^[0-9]+\.[0-9]+\.[0-9]+$/, message: "must be a version" }),
    entry: oneOf(WORKER_PSTACK_ENTRIES),
    reason: string({ min: 1, max: 2000 }),
  },
);
export type WorkerPstack = Infer<typeof workerPstack>;

export const worker = object(
  {
  id,
  bot: id,
  conversation: id,
  turn: nullable(id),
  kind: oneOf(WORKER_KINDS),
  engine: nullable(workerEngine),
  prompt: workerStoredPrompt,
  status: oneOf(WORKER_STATUSES),
  title: label,
  progress: nullable(workerProgress),
  activity: nullable(workerActivity),
  stopRequested: boolean,
  seen: boolean,
  device: nullable(id),
  folder: nullable(filePath),
  placement: nullable(workerPlacement),
  tmux: nullable(workerTmux),
  transcript: nullable(id),
  capabilities: array(oneOf(WORKER_CAPABILITIES), { max: 5 }),
  links: nullable(workerLinks),
  startedAt: timestamp,
  updatedAt: timestamp,
  },
  {
    model: workerModel,
    account: id,
    command: workerCommand,
    progressFile: workerProgressFile,
    progressEverySeconds: workerProgressEverySeconds,
    pstack: workerPstack,
  },
);
export type Worker = Infer<typeof worker>;

export const MAX_PINNED_BOTS = 200;
export const MAX_HIDDEN_BOTS = 200;
export const MAX_BOT_TEAMS = 100;
export const MAX_APPEARANCE_OVERRIDES = 500;
export const MAX_DISPLAY_NAME = 48;

export const pinnedBots = array(id, { max: MAX_PINNED_BOTS });
export const hiddenBots = array(id, { max: MAX_HIDDEN_BOTS });

export const botTeam = object({
  id,
  name: label,
  coordinatorId: id,
  memberIds: array(id, { min: 2, max: TEAM_MEMBER_LIMIT }),
  sessionKey: string({ min: 1, max: 300 }),
  createdAt: count,
  updatedAt: count,
});
export type BotTeam = Infer<typeof botTeam>;
export const botTeams = array(botTeam, { max: MAX_BOT_TEAMS });

export const avatarId = string({
  min: 1,
  max: 64,
  pattern: /^[a-z0-9][a-z0-9-]*$/,
  message: "must be an avatar id: lowercase letters, digits, and -",
});

export const appearanceFields = {
  avatarId,
  colorSlot: integer({ min: 1, max: 64 }),
  displayName: string({ min: 1, max: MAX_DISPLAY_NAME }),
};

export const botAppearance = object({ bot: id }, appearanceFields);
export type BotAppearance = Infer<typeof botAppearance>;

export const clientPrefs = object(
  {
    pins: pinnedBots,
    groups: botTeams,
    appearance: array(botAppearance, { max: MAX_APPEARANCE_OVERRIDES }),
  },
  { teams: botTeams, hidden: hiddenBots },
);
export type ClientPrefs = Infer<typeof clientPrefs>;

export const SKILL_ORIGINS = ["shipped", "user", "auto"] as const;
export const SKILL_EVIDENCE_KINDS = ["skill-load", "tool-failed", "tool-denied", "correction"] as const;
export const SKILL_PROPOSAL_ACTIONS = ["create", "update", "retire"] as const;
export const SKILL_PROPOSAL_STATUSES = ["rejected", "waiting", "verified", "applied", "declined", "stale"] as const;
export const SKILL_RUN_STATUSES = ["running", "done", "abstained", "error"] as const;

export const skillInfo = object(
  { name: slug, description: text },
  {
    origin: oneOf(SKILL_ORIGINS),
    version: nullable(integer({ min: 1 })),
    proposal: nullable(id),
    changedAt: nullable(timestamp),
  },
);
export type SkillInfo = Infer<typeof skillInfo>;

export const skillEvidence = object({
  id,
  turn: id,
  conversation: id,
  bot: id,
  message: nullable(id),
  kind: oneOf(SKILL_EVIDENCE_KINDS),
  skill: nullable(slug),
  tool: nullable(label),
  detail: text,
  createdAt: timestamp,
});
export type SkillEvidence = Infer<typeof skillEvidence>;

export const skillCheck = object({ name: slug, ok: boolean, message: text });
export type SkillCheck = Infer<typeof skillCheck>;

export const skillProposal = object({
  id,
  run: id,
  action: oneOf(SKILL_PROPOSAL_ACTIONS),
  skill: label,
  content: nullable(text),
  retire: nullable(label),
  retireReason: nullable(text),
  evidence: array(label, { max: 50 }),
  occurrences: count,
  reasoning: text,
  checks: array(skillCheck, { max: 32 }),
  judge: nullable(object({ verdict: oneOf(["cleared", "not-cleared"] as const), reason: text })),
  status: oneOf(SKILL_PROPOSAL_STATUSES),
  createdAt: timestamp,
  decidedBy: nullable(label),
  decidedAt: nullable(timestamp),
});
export type SkillProposal = Infer<typeof skillProposal>;

export const skillRun = object({
  id,
  bot: nullable(id),
  trigger: oneOf(["schedule", "manual"] as const),
  status: oneOf(SKILL_RUN_STATUSES),
  note: nullable(text),
  proposals: array(skillProposal, { max: 16 }),
  startedAt: timestamp,
  endedAt: nullable(timestamp),
});
export type SkillRun = Infer<typeof skillRun>;

export const skillLoop = object({
  enabled: boolean,
  judge: integer({ min: 0, max: 100 }),
  bot: nullable(id),
  lastRunAt: nullable(timestamp),
  nextRunAt: nullable(timestamp),
});
export type SkillLoop = Infer<typeof skillLoop>;

export const serverId = string({
  min: 26,
  max: 26,
  pattern: /^[a-z2-7]{26}$/,
  message: "must be a server id",
});
export const relayUrl = string({
  min: 1,
  max: 2048,
  pattern: /^(https:\/\/\S+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/\S*)?)$/,
  message: "must be an https URL or a loopback http URL",
});

export const reach = tagged("kind", {
  address: object({
    url: string({ min: 1, max: 2048, pattern: /^wss?:\/\/\S+$/, message: "must be a ws or wss URL" }),
  }),
  ssh: object({ host: sshHost, port: integer({ min: 1, max: 65_535 }) }),
  key: object({ server: serverId, publicKey: base64url, relays: array(relayUrl, { max: 20 }) }),
});
export type Reach = Infer<typeof reach>;
export const connectInfo = object({
  server: serverId,
  publicKey: base64url,
  relays: array(relayUrl, { max: 20 }),
});
export type ConnectInfo = Infer<typeof connectInfo>;

export const MOVE_PHASES = ["locked", "carried", "handed-over", "cancelled", "reverted"] as const;
export type MovePhase = (typeof MOVE_PHASES)[number];

export const move = object({
  id,
  target: object({ device: id, name: label }),
  reach,
  phase: oneOf(MOVE_PHASES),
  startedAt: timestamp,
  handedOverAt: nullable(timestamp),
  keepUntil: nullable(timestamp),
  reason: nullable(text),
});
export type Move = Infer<typeof move>;

export const moveBlocker = object(
  { on: oneOf(["source", "target", "reach"] as const), text },
  { fix: string({ min: 1, max: 600 }) },
);
export type MoveBlocker = Infer<typeof moveBlocker>;

const agentSide = nullable(object({ version: string({ min: 1, max: 80 }), signedIn: nullable(boolean) }));

export const moveSignIn = object({ name: slug, source: agentSide, target: agentSide, signInAfter: boolean });
export type MoveSignIn = Infer<typeof moveSignIn>;

export const MOVE_FOLDER_KINDS = ["vault", "work", "link"] as const;

export const moveFolder = object({ path: filePath, kind: oneOf(MOVE_FOLDER_KINDS), fix: text });
export type MoveFolder = Infer<typeof moveFolder>;

export const moveSsh = object({ device: id, name: label, host: sshHost, reached: boolean, reason: nullable(text), fix: nullable(text) });
export type MoveSsh = Infer<typeof moveSsh>;

export const yjsUpdate = string({
  min: 0,
  max: 2_000_000,
  pattern: /^[A-Za-z0-9_-]*$/,
  message: "must be base64url without padding",
});

export const DOCUMENT_KINDS = ["page", "collection"] as const;

export const documentRecord = object(
  {
    id,
    kind: oneOf(DOCUMENT_KINDS),
    parent: nullable(id),
    position: string({ min: 1, max: 1024 }),
    title: string({ max: 100_000 }),
    props: jsonValue,
    schema: nullable(jsonValue),
    views: nullable(jsonValue),
    updateSeq: seq,
    updated: timestamp,
    trashedAt: nullable(timestamp),
  },
  {
    conversation: nullable(id),
    name: nullable(label),
  },
);
export type DocumentRecord = Infer<typeof documentRecord>;

export const FILTER_OPERATORS = ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "is_empty", "is_not_empty"] as const;

export const collectionFilter = object(
  { property: string({ min: 1, max: 128 }), operator: oneOf(FILTER_OPERATORS) },
  { value: jsonValue },
);

export const collectionSort = object({
  property: string({ min: 1, max: 128 }),
  direction: oneOf(["asc", "desc"] as const),
});

export const collectionRow = object({
  id,
  title: string({ max: 100_000 }),
  position: string({ min: 1, max: 1024 }),
  props: jsonValue,
  created: timestamp,
  updated: timestamp,
});

export const collectionGroup = object({
  id: nullable(string({ min: 1, max: 200 })),
  name: string({ max: 1_000 }),
  rows: array(id, { max: 10_000 }),
});

export const USAGE_AGENTS = ["claude", "codex", "grok", "antigravity"] as const;
export type UsageAgentName = (typeof USAGE_AGENTS)[number];
export const usageAgentName = oneOf<UsageAgentName | EngineAlias>([...USAGE_AGENTS, "cursor"]);
export const MAX_USAGE_LIMITS = 16;

export const usageLimit = object({
  name: label,
  usedPercent: number({ min: 0, max: 100 }),
  resetsAt: nullable(timestamp),
  window: nullable(integer({ min: 1, max: 525_600 })),
});
export type UsageLimit = Infer<typeof usageLimit>;

export const MAX_USAGE_ROWS = 80;

export const usageReading = object({
  plan: nullable(label),
  limits: array(usageLimit, { max: MAX_USAGE_LIMITS }),
  unknown: nullable(label),
});
export type UsageReading = Infer<typeof usageReading>;

export const usageAgent = object(
  {
    agent: usageAgentName,
    device: label,
    plan: nullable(label),
    limits: array(usageLimit, { max: MAX_USAGE_LIMITS }),
    unknown: nullable(label),
    checkedAt: timestamp,
  },
  {
    devices: array(label, { min: 1, max: 32 }),
    account: string({ min: 3, max: 200 }),
    name: label,
    unlisted: boolean,
    offline: boolean,
    refreshing: boolean,
  },
);
export type UsageAgent = Infer<typeof usageAgent>;

export const usageList = object({ agents: array(usageAgent, { max: MAX_USAGE_ROWS }), checkedAt: timestamp });
export type UsageList = Infer<typeof usageList>;

export const TURN_USAGE_KINDS = ["chat", "routine", "check-in"] as const;
export const BACKGROUND_USAGE_KINDS = [
  "compaction",
  "routing",
  "permission-review",
  "soul",
  "catch-up",
  "skill-loop",
  "vault-tidy",
  "designer",
  "reply-suggest",
  "reply-style",
  "memory-consolidate",
] as const;
export const USAGE_KINDS = [...TURN_USAGE_KINDS, "worker", ...BACKGROUND_USAGE_KINDS] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];
export type BackgroundUsageKind = (typeof BACKGROUND_USAGE_KINDS)[number];

export function isBackgroundUsage(kind: UsageKind): kind is BackgroundUsageKind {
  return (BACKGROUND_USAGE_KINDS as readonly string[]).includes(kind);
}

export const MAX_TOKEN_USAGE_ROWS = 2000;

export const tokenUsageRow = object({
  bot: nullable(id),
  botName: nullable(label),
  model: nullable(modelId),
  kind: oneOf(USAGE_KINDS),
  calls: integer({ min: 1 }),
  input: count,
  output: count,
  cacheRead: nullable(count),
  cacheWrite: nullable(count),
  cacheInput: count,
  costUsd: nullable(number({ min: 0 })),
});
export type TokenUsageRow = Infer<typeof tokenUsageRow>;

export const MAX_TOKEN_USAGE_BUCKETS = 31;

export const tokenUsageBucket = object({
  from: timestamp,
  to: timestamp,
  input: count,
  output: count,
  cacheInput: count,
  cacheRead: count,
  cacheWrite: count,
  costUsd: nullable(number({ min: 0 })),
});
export type TokenUsageBucket = Infer<typeof tokenUsageBucket>;

export const teamPostUsageRow = object({
  post: id,
  conversation: nullable(id),
  text: string({ max: 200 }),
  turns: count,
  calls: integer({ min: 1 }),
  input: count,
  output: count,
  cacheRead: nullable(count),
  cacheWrite: nullable(count),
  cacheInput: count,
  costUsd: nullable(number({ min: 0 })),
});
export type TeamPostUsageRow = Infer<typeof teamPostUsageRow>;

export const SKIPPED_CALL_KINDS = ["check-in", "routine"] as const;

export const skippedCallRow = object({
  bot: nullable(id),
  botName: nullable(label),
  kind: oneOf(SKIPPED_CALL_KINDS),
  calls: integer({ min: 1 }),
});
export type SkippedCallRow = Infer<typeof skippedCallRow>;

export const tokenUsage = object(
  {
    since: timestamp,
    until: timestamp,
    rows: array(tokenUsageRow, { max: MAX_TOKEN_USAGE_ROWS }),
  },
  {
    skipped: array(skippedCallRow, { max: MAX_TOKEN_USAGE_ROWS }),
    posts: array(teamPostUsageRow, { max: MAX_TOKEN_USAGE_ROWS }),
    buckets: array(tokenUsageBucket, { max: MAX_TOKEN_USAGE_BUCKETS }),
  },
);
export type TokenUsage = Infer<typeof tokenUsage>;
