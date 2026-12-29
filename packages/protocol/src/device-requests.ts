import { anyObject, protocolError, stringRecord, type ProtocolError } from "./frames.js";
import { execAskParams, execAskPart, execCommand, execResult } from "./exec.js";
import { SECRET_VALUE_MAX, STEP_PURPOSE_MAX, MEMORY_EXTERNAL_KINDS, MEMORY_PROVIDER_REASONS, releaseVersion, usageAgentName, filePath, id, importSourceName, permissionMode, timestamp, usageReading, workStepKind, workerProgress, workerStoredPrompt } from "./model.js";
import { DEVICE_WORK_REQUESTS } from "./device-work.js";
import { COMPUTER_DEVICE_REQUESTS } from "./computer.js";
import { array, boolean, integer, isPlainObject, jsonValue, nullable, object, oneOf, parse, string, tagged, type Fields, type Infer, type Issue, type Schema } from "./schema.js";

const workerEventRow = tagged("kind", {
  user: object({ text: string({ max: 100_000 }) }),
  assistant: object({ text: string({ max: 100_000 }) }),
  step: object(
    {
      callId: string({ max: 200 }),
      tool: string({ max: 200 }),
      summary: string({ max: 100_000 }),
      status: oneOf(["running", "done", "failed"]),
    },
    {
      arguments: string({ max: 4000 }),
      result: string({ max: 8000 }),
      purpose: string({ min: 1, max: STEP_PURPOSE_MAX }),
      stepKind: workStepKind,
    },
  ),
});

const workerEventChange = object({
  type: oneOf(["insert", "update"]),
  index: integer({ min: 0 }),
  row: workerEventRow,
});

export const ICLOUD_ACCESS_STATES = ["granted", "denied", "restricted", "not_determined", "no_account", "unknown"] as const;
const icloudAccess = oneOf(ICLOUD_ACCESS_STATES);
export const ICLOUD_SERVICES = ["calendar", "reminders", "contacts", "mail"] as const;
export const IPHONE_CHECK_STATUSES = ["ok", "fail", "warn", "skipped", "info"] as const;
const iphoneCheckName = string({ min: 1, max: 64, pattern: /^[a-z_]+$/ });
const iphoneCheck = object({
  check: iphoneCheckName,
  status: oneOf(IPHONE_CHECK_STATUSES),
  required: boolean,
  action: nullable(string({ max: 2000 })),
});

const externalSourcePath = string({ min: 1, max: 1024 });
const externalSourceRoot = string({ min: 1, max: 4096 });
const externalSha256 = string({ min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ });
const externalManifestFile = object({
  path: externalSourcePath,
  sha256: externalSha256,
  size: integer({ min: 0, max: 1_048_576 }),
  mtime: timestamp,
});
const externalSkipCounts = object({
  hidden: integer({ min: 0 }),
  episodic: integer({ min: 0 }),
  symlink: integer({ min: 0 }),
  oversize: integer({ min: 0 }),
  limit: integer({ min: 0 }),
  secret: integer({ min: 0 }),
});
const externalSourceRequest = {
  sourceId: id,
  root: externalSourceRoot,
};
const memoryExportRelPath = string({ min: 1, max: 1024 });
const memoryExportChunk = string({ max: 349_528, pattern: /^[A-Za-z0-9+/]*={0,2}$/, message: "must be base64" });
const MEMORY_EXPORT_MAX_BYTES = 10 * 1024 * 1024;
const MEMORY_EXPORT_MAX_RECORDS = 5_000;

export const DEVICE_REQUESTS = {
  "device.ping": {
    params: object({}, { count: integer({ min: 0, max: 16 }) }),
    part: object({ index: integer({ min: 0, max: 15 }) }),
    result: object({ device: id, time: timestamp }),
  },
  "device.update": {
    params: object({ version: releaseVersion }),
    part: object({}),
    result: object({ from: releaseVersion, to: releaseVersion }),
  },
  "import.files": {
    params: object({ source: importSourceName }, { from: string({ min: 1, max: 4096 }) }),
    part: object({ data: string({ min: 1, max: 699_052 }) }),
    result: object({ files: integer({ min: 0 }), bytes: integer({ min: 0 }) }),
  },
  "worker.start": {
    params: object({
      worker: id,
      engine: string({ min: 1, max: 100 }),
      folder: string({ min: 1, max: 4096 }),
      prompt: workerStoredPrompt,
      env: stringRecord,
    }),
    part: object({}),
    result: object({ tmux: nullable(string({ min: 1, max: 300 })), problem: nullable(string({ max: 2000 })) }),
  },
  "worker.resume": {
    params: object({
      worker: id,
      previous: string({ min: 1, max: 300 }),
      engine: string({ min: 1, max: 100 }),
      folder: string({ min: 1, max: 4096 }),
      prompt: workerStoredPrompt,
      env: stringRecord,
    }),
    part: object({}),
    result: object({ tmux: nullable(string({ min: 1, max: 300 })), problem: nullable(string({ max: 2000 })) }),
  },
  "worker.steer": {
    params: object({ tmux: string({ min: 1, max: 300 }), text: string({ min: 1, max: 8000 }) }),
    part: object({}),
    result: object({}),
  },
  "worker.stop": {
    params: object({ tmux: string({ min: 1, max: 300 }) }),
    part: object({}),
    result: object({}),
  },
  "worker.acp.start": {
    params: object(
      {
        worker: id,
        engine: string({ min: 1, max: 100 }),
        folder: string({ min: 1, max: 4096 }),
        prompt: workerStoredPrompt,
        mode: permissionMode,
        env: stringRecord,
      },
      { authMethod: string({ min: 1, max: 100 }) },
    ),
    part: object({}),
    result: object({ session: nullable(string({ min: 1, max: 300 })), problem: nullable(string({ max: 2000 })) }),
  },
  "worker.acp.steer": {
    params: object({ session: string({ min: 1, max: 300 }), text: string({ min: 1, max: 8000 }) }),
    part: object({}),
    result: object({}),
  },
  "worker.acp.stop": {
    params: object({ session: string({ min: 1, max: 300 }) }),
    part: object({}),
    result: object({}),
  },
  "worker.events": {
    params: object({ after: nullable(integer({ min: 0 })), limit: integer({ min: 1, max: 500 }) }),
    part: object({}),
    result: object(
      {
        events: array(
          object(
            { id: integer({ min: 1 }), worker: id, tmux: string({ min: 1, max: 300 }), time: timestamp, run: string({ min: 1, max: 40 }), turnEnded: boolean },
            { rows: array(workerEventChange), progress: nullable(workerProgress), screen: nullable(string({ min: 1, max: 2000 })) },
          ),
        ),
      },
      {
        deltas: array(object({ worker: id, tmux: string({ min: 1, max: 300 }), text: string({ max: 100_000 }) }), { max: 100 }),
      },
    ),
  },
  "worker.events.ack": {
    params: object({ through: integer({ min: 0 }) }),
    part: object({}),
    result: object({}),
  },
  "terminal.attach": {
    params: object({
      terminal: id,
      tmux: string({ min: 1, max: 300 }),
      mode: oneOf(["watch", "control"]),
      cols: integer({ min: 1, max: 1000 }),
      rows: integer({ min: 1, max: 1000 }),
    }),
    part: object({ data: string({ max: 200000 }) }),
    result: object({ exitCode: nullable(integer()) }),
  },
  "terminal.write": {
    params: object({ terminal: id, data: string({ max: 200000 }) }),
    part: object({}),
    result: object({}),
  },
  "terminal.new": {
    params: object({ folder: filePath, command: execCommand }),
    part: object({}),
    result: object({}),
  },
  "primary.moved": {
    params: object({ name: string({ min: 1, max: 200 }), address: nullable(string({ min: 1, max: 2048, pattern: /^wss?:\/\/\S+$/, message: "must be a ws or wss URL" })) }),
    part: object({}),
    result: object({}),
  },
  "device.secret": {
    params: object({ path: string({ min: 1, max: 4096 }), value: string({ min: 1, max: SECRET_VALUE_MAX }) }),
    part: object({}),
    result: object({}),
  },
  "device.exec": {
    params: execAskParams,
    part: execAskPart,
    result: execResult,
  },
  "terminal.resize": {
    params: object({ terminal: id, cols: integer({ min: 1, max: 1000 }), rows: integer({ min: 1, max: 1000 }) }),
    part: object({}),
    result: object({}),
  },
  ...DEVICE_WORK_REQUESTS,
  "desktop.call": {
    params: object({ bot: id, name: string({ min: 1, max: 64, pattern: /^[a-z0-9_]+$/ }) }, { arguments: jsonValue }),
    part: object({ data: string({ min: 1, max: 699_052 }) }),
    result: object({ ok: boolean, text: string({ max: 100_000 }), image: boolean }),
  },
  "desktop.stop": {
    params: object({ bot: id, remove: boolean }),
    part: object({}),
    result: object({}),
  },
  "usage.read": {
    params: object({ agent: usageAgentName }),
    part: object({}),
    result: usageReading,
  },
  "icloud.access": {
    params: object({ prompt: boolean }),
    part: object({}, { waiting: oneOf(ICLOUD_SERVICES) }),
    result: object({
      calendar: icloudAccess,
      reminders: icloudAccess,
      contacts: icloudAccess,
      mail: icloudAccess,
    }),
  },
  "icloud.call": {
    params: object({ tool: string({ min: 1, max: 64, pattern: /^icloud_[a-z_]+$/ }) }, { arguments: jsonValue }),
    part: object({}),
    result: object({ ok: boolean, text: string({ max: 100_000 }) }),
  },
  "iphone.access": {
    params: object({}),
    part: object({ waiting: iphoneCheckName }),
    result: object({
      ready: boolean,
      connection: nullable(oneOf(["usb", "wifi"])),
      checks: array(iphoneCheck, { max: 32 }),
    }),
  },
  "iphone.call": {
    params: object({ tool: string({ min: 1, max: 64, pattern: /^iphone_[a-z]+$/ }) }, { arguments: jsonValue }),
    part: object({ data: string({ min: 1, max: 699_052 }) }),
    result: object({ ok: boolean, text: string({ max: 100_000 }), image: nullable(oneOf(["image/png"])) }),
  },
  "memory.aside.status": {
    params: object({}),
    part: object({}),
    result: object({ installed: boolean }, { version: nullable(string({ min: 1, max: 128 })) }),
  },
  "memory.source.probe": {
    params: object({}),
    part: object({}),
    result: object({
      kinds: array(
        object({
          kind: oneOf(MEMORY_EXTERNAL_KINDS),
          available: boolean,
          version: nullable(string({ min: 1, max: 128 })),
          reason: nullable(oneOf(MEMORY_PROVIDER_REASONS)),
        }),
        { max: 4 },
      ),
    }),
  },
  "memory.source.scan": {
    params: object({
      ...externalSourceRequest,
      include: array(externalSourcePath, { max: 100 }),
      exclude: array(externalSourcePath, { max: 100 }),
      known: array(externalManifestFile, { max: 2_000 }),
    }),
    part: object({}),
    result: object({
      files: array(externalManifestFile, { max: 2_000 }),
      removed: array(externalSourcePath, { max: 2_000 }),
      skipped: externalSkipCounts,
      truncated: boolean,
    }),
  },
  "memory.source.read": {
    params: object({
      ...externalSourceRequest,
      path: externalSourcePath,
      offset: integer({ min: 0, max: 1_048_576 }),
    }),
    part: object({}),
    result: object({
      data: string({ max: 360_000 }),
      size: integer({ min: 0, max: 1_048_576 }),
      nextOffset: integer({ min: 0, max: 1_048_576 }),
    }),
  },
  "memory.export.put": {
    params: object({
      targetId: id,
      root: externalSourceRoot,
      path: memoryExportRelPath,
      offset: integer({ min: 0, max: MEMORY_EXPORT_MAX_BYTES }),
      data: memoryExportChunk,
      end: oneOf(["more", "last", "abort"]),
    }),
    part: object({}),
    result: object({ bytes: integer({ min: 0, max: MEMORY_EXPORT_MAX_BYTES }) }),
  },
  "memory.export.finish": {
    params: object({
      targetId: id,
      root: externalSourceRoot,
      exportedAt: timestamp,
      recordCount: integer({ min: 0, max: MEMORY_EXPORT_MAX_RECORDS }),
      manifestHash: externalSha256,
      files: array(
        object({
          path: memoryExportRelPath,
          sha256: externalSha256,
          size: integer({ min: 0, max: MEMORY_EXPORT_MAX_BYTES }),
        }),
        { max: MEMORY_EXPORT_MAX_RECORDS },
      ),
    }),
    part: object({}),
    result: object({
      written: integer({ min: 0 }),
      unchanged: integer({ min: 0 }),
      removed: integer({ min: 0 }),
    }),
  },
  ...COMPUTER_DEVICE_REQUESTS,
};

export type DeviceRequests = typeof DEVICE_REQUESTS;
export type DeviceRequestName = keyof DeviceRequests;
export type DeviceParams<N extends DeviceRequestName> = Infer<DeviceRequests[N]["params"]>;
export type DevicePart<N extends DeviceRequestName> = Infer<DeviceRequests[N]["part"]>;
export type DeviceResult<N extends DeviceRequestName> = Infer<DeviceRequests[N]["result"]>;

export const APP_DEVICE_REQUESTS = ["terminal.new"] as const;
export type AppDeviceRequestName = (typeof APP_DEVICE_REQUESTS)[number];

export function isAppDeviceRequest(name: string): name is AppDeviceRequestName {
  return (APP_DEVICE_REQUESTS as readonly string[]).includes(name);
}

export const DEVICE_REQUEST_NAMES = Object.keys(DEVICE_REQUESTS) as DeviceRequestName[];

export function isDeviceRequestName(value: unknown): value is DeviceRequestName {
  return typeof value === "string" && Object.hasOwn(DEVICE_REQUESTS, value);
}

export type AskFrame = {
  [N in DeviceRequestName]: { readonly ask: number; readonly name: N; readonly params: DeviceParams<N> };
}[DeviceRequestName];

export type CancelFrame = { readonly cancel: number };

export type PartFrame<N extends DeviceRequestName = DeviceRequestName> = {
  readonly part: number;
  readonly data: DevicePart<N>;
};

export type AnswerFrame<N extends DeviceRequestName = DeviceRequestName> =
  | { readonly answer: number; readonly ok: true; readonly result: DeviceResult<N> }
  | { readonly answer: number; readonly ok: false; readonly error: ProtocolError };

export type PrimaryFrame =
  | { readonly kind: "ask"; readonly frame: AskFrame }
  | { readonly kind: "cancel"; readonly frame: CancelFrame };

export type DeviceFrame =
  | { readonly kind: "part"; readonly name: DeviceRequestName; readonly frame: PartFrame }
  | { readonly kind: "answer"; readonly name: DeviceRequestName; readonly frame: AnswerFrame };

export type AskFailure = {
  readonly ok: false;
  readonly code: "bad_frame" | "unknown_method" | "invalid_params";
  readonly id: number | null;
  readonly issues: readonly Issue[];
};

export type DeviceFrameFailure = { readonly ok: false; readonly id: number | null; readonly issues: readonly Issue[] };

const askId = integer({ min: 0 });
const askEnvelope = object({ ask: askId, name: string({ min: 1, max: 100 }), params: anyObject });
const cancelEnvelope = object({ cancel: askId });
const partEnvelope = object({ part: askId, data: anyObject });
const answerEnvelope = object({ answer: askId, ok: boolean }, { result: anyObject, error: protocolError });

export function isPrimaryFrame(value: unknown): boolean {
  return isPlainObject(value) && (Object.hasOwn(value, "ask") || Object.hasOwn(value, "cancel"));
}

export function isDeviceFrame(value: unknown): boolean {
  return isPlainObject(value) && (Object.hasOwn(value, "part") || Object.hasOwn(value, "answer"));
}

export function parsePrimaryFrame(value: unknown): { readonly ok: true; readonly value: PrimaryFrame } | AskFailure {
  if (isPlainObject(value) && Object.hasOwn(value, "cancel")) {
    const envelope = parse(cancelEnvelope, value);
    if (!envelope.ok) return { ok: false, code: "bad_frame", id: null, issues: envelope.issues };
    return { ok: true, value: { kind: "cancel", frame: envelope.value } };
  }
  const envelope = parse(askEnvelope, value);
  if (!envelope.ok) return { ok: false, code: "bad_frame", id: readId(value, "ask"), issues: envelope.issues };
  const { ask, name, params } = envelope.value;
  if (!isDeviceRequestName(name)) {
    return { ok: false, code: "unknown_method", id: ask, issues: [{ path: "name", message: `unknown device request ${name}` }] };
  }
  const schema: Schema<unknown> = DEVICE_REQUESTS[name].params;
  const checked = parse(schema, params);
  if (!checked.ok) return { ok: false, code: "invalid_params", id: ask, issues: under("params", checked.issues) };
  return { ok: true, value: { kind: "ask", frame: { ask, name, params: checked.value } as AskFrame } };
}

export function parseDeviceFrame(
  value: unknown,
  nameOf: (ask: number) => DeviceRequestName | undefined,
  fields: Fields,
): { readonly ok: true; readonly value: DeviceFrame } | DeviceFrameFailure {
  if (isPlainObject(value) && Object.hasOwn(value, "part")) {
    const envelope = parse(partEnvelope, value, fields);
    if (!envelope.ok) return { ok: false, id: readId(value, "part"), issues: envelope.issues };
    const { part, data } = envelope.value;
    const name = nameOf(part);
    if (name === undefined) return noOpenAsk(part);
    const schema: Schema<unknown> = DEVICE_REQUESTS[name].part;
    const checked = parse(schema, data, fields);
    if (!checked.ok) return { ok: false, id: part, issues: under("data", checked.issues) };
    return { ok: true, value: { kind: "part", name, frame: { part, data: checked.value } as PartFrame } };
  }
  const envelope = parse(answerEnvelope, value, fields);
  if (!envelope.ok) return { ok: false, id: readId(value, "answer"), issues: envelope.issues };
  const { answer, ok, result, error } = envelope.value;
  const name = nameOf(answer);
  if (name === undefined) return noOpenAsk(answer);
  if (!ok) {
    if (!error || result !== undefined) {
      return { ok: false, id: answer, issues: [{ path: "error", message: "a failed answer has an error and no result" }] };
    }
    return { ok: true, value: { kind: "answer", name, frame: { answer, ok, error } } };
  }
  if (error !== undefined || result === undefined) {
    return { ok: false, id: answer, issues: [{ path: "result", message: "a successful answer has a result and no error" }] };
  }
  const schema: Schema<unknown> = DEVICE_REQUESTS[name].result;
  const checked = parse(schema, result, fields);
  if (!checked.ok) return { ok: false, id: answer, issues: under("result", checked.issues) };
  return { ok: true, value: { kind: "answer", name, frame: { answer, ok, result: checked.value } as AnswerFrame } };
}

function noOpenAsk(ask: number): DeviceFrameFailure {
  return { ok: false, id: null, issues: [{ path: "", message: `no open ask ${String(ask)}` }] };
}

function readId(value: unknown, field: string): number | null {
  if (!isPlainObject(value)) return null;
  const candidate = value[field];
  return askId.check(candidate, "", []) ? (candidate as number) : null;
}

function under(field: string, issues: readonly Issue[]): Issue[] {
  return issues.map((issue) => ({ ...issue, path: issue.path === "" ? field : `${field}.${issue.path}` }));
}
