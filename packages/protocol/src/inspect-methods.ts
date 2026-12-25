import { array, boolean, integer, nullable, object, oneOf, string } from "./schema.js";
import {
  CONVERSATION_KINDS,
  TURN_STATES,
  TURN_TRIGGERS,
  WORKER_KINDS,
  WORKER_STATUSES,
  count,
  filePath,
  id,
  label,
  seq,
  timestamp,
  workerEngine,
  workerModel,
} from "./model.js";

const INSPECT_TURN_FILTERS = ["running", "queued", "done", "failed"] as const;
const INSPECT_CONVERSATION_KINDS = ["main", "seat", "team", "worker"] as const;
const INSPECT_THREAD_FILTER_KINDS = ["user", "assistant", "progress", "worker", "step"] as const;
const INSPECT_THREAD_MESSAGE_KINDS = [
  "user",
  "assistant",
  "progress",
  "worker",
  "step",
  "event",
  "card",
  "file",
  "connect",
] as const;

const PROMPT_HEAD_MAX = 200;
const TEXT_HEAD_MAX = 300;

const inspectTurn = object({
  id,
  conversation: id,
  kind: oneOf(CONVERSATION_KINDS),
  bot: id,
  trigger: oneOf(TURN_TRIGGERS),
  state: oneOf(TURN_STATES),
  queued: boolean,
  startedAt: timestamp,
  endedAt: nullable(timestamp),
  ageSeconds: count,
  promptHead: string({ max: PROMPT_HEAD_MAX }),
});

const inspectQueueTurn = object(
  {
    id,
    trigger: oneOf(TURN_TRIGGERS),
    state: oneOf(["running", "queued"] as const),
    queued: boolean,
    startedAt: timestamp,
    ageSeconds: count,
    promptHead: string({ max: PROMPT_HEAD_MAX }),
  },
  {
    position: integer({ min: 1 }),
    wakeLines: array(string({ min: 1, max: 200 }), { max: 50 }),
  },
);

const inspectQueueConversation = object({
  id,
  kind: oneOf(CONVERSATION_KINDS),
  bot: id,
  active: array(inspectQueueTurn, { max: 100 }),
  queued: array(inspectQueueTurn, { max: 100 }),
});

const inspectConversation = object({
  id,
  kind: oneOf(CONVERSATION_KINDS),
  bot: id,
  team: nullable(id),
  lastActivity: timestamp,
});

const inspectThreadMessage = object({
  seq,
  createdAt: timestamp,
  kind: oneOf(INSPECT_THREAD_MESSAGE_KINDS),
  author: label,
  turnState: nullable(oneOf(TURN_STATES)),
  textHead: string({ max: TEXT_HEAD_MAX }),
});

const inspectWorkerTurn = object({
  id,
  trigger: oneOf(TURN_TRIGGERS),
  state: oneOf(TURN_STATES),
  queued: boolean,
  startedAt: timestamp,
  endedAt: nullable(timestamp),
  ageSeconds: count,
  promptHead: string({ max: PROMPT_HEAD_MAX }),
});

const inspectWorker = object({
  id,
  bot: id,
  conversation: id,
  turn: nullable(id),
  kind: oneOf(WORKER_KINDS),
  engine: nullable(workerEngine),
  model: nullable(workerModel),
  account: nullable(id),
  status: oneOf(WORKER_STATUSES),
  title: label,
  seen: boolean,
  startedAt: timestamp,
  updatedAt: timestamp,
  folder: nullable(filePath),
  transcript: nullable(id),
  transcriptPath: nullable(string({ min: 1, max: 4096 })),
  device: nullable(id),
  recentTurns: array(inspectWorkerTurn, { max: 10 }),
});

const inspectLogLine = object({
  ts: nullable(timestamp),
  level: nullable(oneOf(["info", "error"] as const)),
  event: nullable(string({ min: 1, max: 200 })),
  fields: string({ max: 2000 }),
});

export const INSPECT_METHODS = {
  "inspect.turns": {
    params: object(
      {},
      {
        conversation: id,
        bot: id,
        team: id,
        status: oneOf(INSPECT_TURN_FILTERS),
        since: timestamp,
        limit: integer({ min: 1, max: 200 }),
      },
    ),
    result: object({ turns: array(inspectTurn, { max: 200 }) }),
  },
  "inspect.queue": {
    params: object({}, { all: boolean, conversation: id }),
    result: object({ conversations: array(inspectQueueConversation, { max: 100 }) }),
  },
  "inspect.conversations": {
    params: object({}, { bot: id, team: id, kind: oneOf(INSPECT_CONVERSATION_KINDS) }),
    result: object({ conversations: array(inspectConversation, { max: 200 }) }),
  },
  "inspect.thread": {
    params: object(
      { conversation: id },
      {
        limit: integer({ min: 1, max: 200 }),
        since: timestamp,
        kinds: array(oneOf(INSPECT_THREAD_FILTER_KINDS), { min: 1, max: 5 }),
      },
    ),
    result: object({
      conversation: id,
      messages: array(inspectThreadMessage, { max: 200 }),
      more: boolean,
    }),
  },
  "inspect.worker": {
    params: object({ id }),
    result: inspectWorker,
  },
  "inspect.logs": {
    params: object(
      {},
      {
        grep: string({ min: 1, max: 200 }),
        conversation: id,
        since: timestamp,
        limit: integer({ min: 1, max: 500 }),
      },
    ),
    result: object({ lines: array(inspectLogLine, { max: 500 }) }),
  },
} as const;
