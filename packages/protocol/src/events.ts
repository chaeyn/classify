import {
  signInEngine,
  SIGN_IN_PHASES,
  account,
  approval,
  base64url,
  bot,
  botAppearance,
  botTeams,
  elicitation,
  connection,
  connector,
  conversation,
  count,
  device,
  emoji,
  id,
  importSourceName,
  importStage,
  label,
  message,
  modelList,
  move,
  pinnedBots,
  hiddenBots,
  NOTICE_KINDS,
  pin,
  agent,
  pluginRecord,
  queuedItem,
  routine,
  routineRun,
  hook,
  run,
  seq,
  worker as workerRecord,
  settings,
  slug,
  sttPartial,
  text,
  turn,
  url,
  documentRecord,
  yjsUpdate,
  backupRun,
  usageList,
} from "./model.js";
import { array, boolean, integer, nullable, object, oneOf, string, tagged, type Infer, type Schema } from "./schema.js";

export const EVENTS = {
  challenge: object({ nonce: base64url, protocol: integer({ min: 1 }) }),
  reset: object({}),
  bot: tagged("change", {
    upsert: object({ bot }),
    delete: object({ id }),
  }),
  conversation,
  message,
  "message.delta": object({ conversation: id, turn: id, message: id, text }),
  "team.classifying": object({ conversation: id, post: id, bot: nullable(id) }),
  turn,
  read: object({ conversation: id, readSeq: seq, unread: count }),
  reaction: object({ message: id, conversation: id, bot: nullable(id), emoji, removed: boolean }),
  approval,
  elicitation,
  account: tagged("change", {
    upsert: object({ account }),
    delete: object({ id }),
  }),
  "account.signIn": object(
    { signIn: id, account: id, engine: signInEngine, phase: oneOf(SIGN_IN_PHASES) },
    { url, userCode: string({ min: 1, max: 64 }), reason: text },
  ),
  model: modelList,
  settings,
  device,
  notice: object({
    kind: oneOf(NOTICE_KINDS),
    bot: id,
    conversation: id,
    seq,
    title: label,
    text,
  }),
  connector: tagged("change", {
    upsert: object({ connector }),
    delete: object({ id: slug }),
  }),
  connection: tagged("change", {
    upsert: object({ connection }),
    delete: object({ id }),
  }),
  plugin: tagged("change", {
    upsert: object({ plugin: pluginRecord }),
    delete: object({ id: slug }),
  }),
  routine: tagged("change", {
    upsert: object({ routine }),
    delete: object({ id }),
  }),
  "routine.run": routineRun,
  hook: tagged("change", {
    upsert: object({ hook }),
    delete: object({ id }),
  }),
  run,
  prefs: tagged("change", {
    pins: object({ pins: pinnedBots }),
    hidden: object({ hidden: hiddenBots }),
    groups: object({ groups: botTeams }, { teams: botTeams }),
    appearance: botAppearance,
  }),
  "conversation.queue": object({ conversation: id, items: array(queuedItem, { max: 1000 }) }),
  pin: object({ pins: array(pin, { max: 1000 }) }),
  agent: object({ agents: array(agent, { max: 1000 }) }),
  worker: workerRecord,
  move,
  import: object({ source: importSourceName, stage: importStage, done: count, total: count }),
  document: tagged("change", {
    upsert: object({ document: documentRecord }),
    delete: object({ id }),
  }),
  "document.update": object({ id, update: yjsUpdate, origin: string({ min: 1, max: 256 }) }),
  backup: backupRun,
  usage: usageList,
  "voice.stt.partial": sttPartial,
  "send.latency": object(
    { request: id },
    {
      ingressToAckMs: integer({ min: 0, max: 3_600_000 }),
      ingressToContextReadyMs: integer({ min: 0, max: 3_600_000 }),
      contextReadyToStreamCallMs: integer({ min: 0, max: 3_600_000 }),
      ackToFirstAnswerMs: integer({ min: 0, max: 3_600_000 }),
      streamCallToFirstAnswerMs: integer({ min: 0, max: 3_600_000 }),
      firstAnswerToStreamEndMs: integer({ min: 0, max: 3_600_000 }),
      firstAnswerToOutboundMs: integer({ min: 0, max: 3_600_000 }),
    },
  ),
} as const satisfies Record<string, Schema<unknown>>;

export type Events = typeof EVENTS;
export type EventName = keyof Events;
export type EventData<E extends EventName> = Infer<Events[E]>;

export const EVENT_NAMES = Object.keys(EVENTS) as EventName[];

export function isEventName(value: unknown): value is EventName {
  return typeof value === "string" && Object.hasOwn(EVENTS, value);
}
