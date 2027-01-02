import type { DatabaseSync } from "node:sqlite";
import { parse, url, voiceTtsVoice, type Params, type VoiceExternalState, type VoiceTtsVoice } from "@chaeyn/classify-protocol";
import { lockedError, rethrowSeal } from "../accounts/accounts.js";
import { text } from "../db/rows.js";
import type { SecretStore } from "../secrets/store.js";
import type { ExternalEndpoint } from "./external.js";
import type { VoiceEngines } from "./registry.js";

export const EXTERNAL_SECRET = "voice:external";
export const SONIOX_SECRET = "voice:soniox";
const EXTERNAL_SETTING = "voice.external";
export const NOTICE_SETTING = "voice.notice";
const TTS_VOICE_SETTING = "voice.tts.voice";

function readSetting(db: DatabaseSync, key: string): unknown {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (row === undefined) return undefined;
  try {
    return JSON.parse(text(row, "value")) as unknown;
  } catch {
    return undefined;
  }
}

function writeSetting(db: DatabaseSync, key: string, value: unknown): void {
  if (value === null) {
    db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    return;
  }
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

export function readExternalUrl(db: DatabaseSync): string | null {
  const parsed = parse(url, readSetting(db, EXTERNAL_SETTING));
  return parsed.ok ? parsed.value : null;
}

export function readTtsVoice(db: DatabaseSync): VoiceTtsVoice {
  const parsed = parse(voiceTtsVoice, readSetting(db, TTS_VOICE_SETTING));
  return parsed.ok ? parsed.value : "seoyeon";
}

export function writeTtsVoice(db: DatabaseSync, voice: VoiceTtsVoice): void {
  writeSetting(db, TTS_VOICE_SETTING, voice);
}

async function keyFor(secrets: SecretStore, address: string): Promise<string | null> {
  if (secrets.locked()) return null;
  try {
    const raw = await secrets.get(EXTERNAL_SECRET);
    const saved = raw === null ? null : (JSON.parse(raw) as { url?: unknown; apiKey?: unknown });
    return saved?.url === address && typeof saved.apiKey === "string" && saved.apiKey.length > 0 ? saved.apiKey : null;
  } catch {
    return null;
  }
}

export async function readExternal(db: DatabaseSync, secrets: SecretStore): Promise<ExternalEndpoint | null> {
  const address = readExternalUrl(db);
  return address === null ? null : { url: address, apiKey: await keyFor(secrets, address) };
}

export async function readExternalState(db: DatabaseSync, secrets: SecretStore): Promise<VoiceExternalState | null> {
  const endpoint = await readExternal(db, secrets);
  return endpoint === null ? null : { url: endpoint.url, keySaved: endpoint.apiKey !== null };
}

export async function writeExternal(db: DatabaseSync, secrets: SecretStore, params: Params<"voice.external.set">): Promise<void> {
  if (params.url === null) {
    writeSetting(db, EXTERNAL_SETTING, null);
    if (!secrets.locked()) await secrets.delete(EXTERNAL_SECRET).catch(rethrowSeal);
    return;
  }
  if (params.apiKey !== undefined) {
    if (secrets.locked()) throw lockedError(secrets);
    try {
      if (params.apiKey === null) await secrets.delete(EXTERNAL_SECRET);
      else await secrets.put(EXTERNAL_SECRET, JSON.stringify({ url: params.url, apiKey: params.apiKey.trim() }));
    } catch (error) {
      rethrowSeal(error);
    }
  }
  writeSetting(db, EXTERNAL_SETTING, params.url);
}

export function writeNotice(db: DatabaseSync, notice: string): void {
  writeSetting(db, NOTICE_SETTING, notice);
}

export function takeNotice(db: DatabaseSync): string | null {
  const notice = readSetting(db, NOTICE_SETTING);
  if (notice === undefined) return null;
  writeSetting(db, NOTICE_SETTING, null);
  return typeof notice === "string" && notice.length > 0 ? notice : null;
}

export async function removeSonioxKey(secrets: SecretStore): Promise<void> {
  if (secrets.locked()) return;
  try {
    if ((await secrets.get(SONIOX_SECRET)) !== null) await secrets.delete(SONIOX_SECRET);
  } catch {
    return;
  }
}

export function chosenEngines(engines: VoiceEngines, externalUrl: string | null): ReadonlySet<string> {
  if (externalUrl === null) return new Set();
  return new Set([...engines.stt, ...engines.tts].filter((engine) => engine.backend === "external").map((engine) => engine.id));
}
