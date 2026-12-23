import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { array, object, parse, relayUrl } from "@chaeyn/classify-protocol";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";

export const RELAYS_FILENAME = "relays.json";

const relayList = object({ relays: array(relayUrl, { max: 20 }) });

export function relaysFile(root: string): string {
  return join(root, RELAYS_FILENAME);
}

export async function readRelays(root: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(relaysFile(root), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new DaemonError("config-invalid", "relays.json is not valid JSON", { cause: error });
  }
  const parsed = parse(relayList, value);
  if (!parsed.ok) {
    const detail = parsed.issues
      .map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path}: ${issue.message}`))
      .join("; ");
    throw new DaemonError("config-invalid", `relays.json: ${detail}`);
  }
  return [...parsed.value.relays];
}

export async function writeRelays(root: string, relays: readonly string[]): Promise<string[]> {
  const unique: string[] = [];
  for (const url of relays) {
    const parsed = parse(relayUrl, url);
    if (!parsed.ok) throw new DaemonError("invalid-params", `${url} is not an https relay URL`);
    if (!unique.includes(parsed.value)) unique.push(parsed.value);
  }
  await mkdir(root, { recursive: true, mode: DIRECTORY_MODE });
  const file = relaysFile(root);
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ relays: unique }, null, 2)}\n`, { mode: FILE_MODE });
  await chmod(temporary, FILE_MODE);
  await rename(temporary, file);
  await chmod(file, FILE_MODE);
  return unique;
}

export async function addRelay(root: string, url: string): Promise<string[]> {
  const relays = await readRelays(root);
  if (!relays.includes(url)) relays.push(url);
  return writeRelays(root, relays);
}

export async function removeRelay(root: string, url: string): Promise<string[]> {
  const relays = await readRelays(root);
  return writeRelays(
    root,
    relays.filter((relay) => relay !== url),
  );
}