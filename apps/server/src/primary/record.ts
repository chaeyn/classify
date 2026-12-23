import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  array,
  base64url,
  id,
  integer,
  move,
  nullable,
  object,
  parse,
  parseJson,
  string,
  timestamp,
  type Infer,
  type Move,
} from "@chaeyn/classify-protocol";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { FILE_MODE } from "../daemon/paths.js";

const moveRecord = object(
  {
    ...move.required,
    version: integer({ min: 1, max: 1 }),
    copyDeletedAt: nullable(timestamp),
    devices: array(object({ id, publicKey: base64url }), { max: 10_000 }),
  },
  { apps: string({ min: 1, max: 2048, pattern: /^wss?:\/\/\S+$/, message: "must be a ws or wss URL" }) },
);

export type MoveRecord = Infer<typeof moveRecord>;

export function moveRecordFile(dataDir: string): string {
  return `${resolve(dataDir)}.move.json`;
}

export function joinedKeyFile(dataDir: string): string {
  return `${resolve(dataDir)}.move.key`;
}

export function readMoveRecord(file: string): MoveRecord | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  const json = parseJson(text);
  const parsed = json.ok ? parse(moveRecord, json.value) : null;
  if (parsed === null || !parsed.ok)
    throw new DaemonError("refused", `${file} is not a valid move record`);
  return parsed.value;
}

export function writeMoveRecord(file: string, record: MoveRecord): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, {
    mode: FILE_MODE,
  });
  chmodSync(temporary, FILE_MODE);
  renameSync(temporary, file);
}

export function toMove(record: MoveRecord): Move {
  return {
    id: record.id,
    target: record.target,
    reach: record.reach,
    phase: record.phase,
    startedAt: record.startedAt,
    handedOverAt: record.handedOverAt,
    keepUntil: record.keepUntil,
    reason: record.reason,
  };
}
