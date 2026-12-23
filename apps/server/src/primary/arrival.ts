import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  base64url,
  boolean,
  id,
  integer,
  move,
  nullable,
  object,
  parse,
  parseJson,
  type Infer,
} from "@chaeyn/classify-protocol";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { FILE_MODE } from "../daemon/paths.js";
import type { SecretStore } from "../secrets/store.js";
import { dataCounts } from "./bundle.js";
import { moveKeyFromPem, openEntries } from "./seal.js";

const ARRIVAL_FILENAME = "arrival.json";
export const STAGE_KEY = "key.pem";
export const STAGE_SEALED = "secrets.sealed";

const arrivalRecord = object({
  version: integer({ min: 1, max: 1 }),
  held: boolean,
  move,
  source: id,
  counts: dataCounts,
  sealKey: nullable(base64url),
});

export type ArrivalRecord = Infer<typeof arrivalRecord>;

export function arriveStage(dataDir: string): string {
  return `${resolve(dataDir)}.arrive`;
}

export function arrivalFile(dataDir: string): string {
  return join(dataDir, ARRIVAL_FILENAME);
}

export function readArrival(file: string): ArrivalRecord | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  const json = parseJson(text);
  const parsed = json.ok ? parse(arrivalRecord, json.value) : null;
  if (parsed === null || !parsed.ok)
    throw new DaemonError("refused", `${file} is not a valid arrival record`);
  return parsed.value;
}

export function writeArrival(file: string, record: ArrivalRecord): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, {
    mode: FILE_MODE,
  });
  chmodSync(temporary, FILE_MODE);
  renameSync(temporary, file);
}

export async function importArrivedSecrets(input: {
  readonly dataDir: string;
  readonly arrival: ArrivalRecord;
  readonly secrets: SecretStore;
}): Promise<number> {
  const stage = arriveStage(input.dataDir);
  const sealKey = input.arrival.sealKey;
  if (sealKey === null) {
    await rm(stage, { recursive: true, force: true });
    return 0;
  }
  let pem: string;
  let blob: Buffer;
  try {
    pem = await readFile(join(stage, STAGE_KEY), "utf8");
    blob = await readFile(join(stage, STAGE_SEALED));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return 0;
    throw error;
  }
  const key = moveKeyFromPem(pem);
  const entries = openEntries(
    blob,
    sealKey,
    key.privateKey,
    input.arrival.move.id,
  );
  for (const [entry, value] of entries) await input.secrets.put(entry, value);
  await rm(stage, { recursive: true, force: true });
  return entries.size;
}
