import type { DatabaseSync } from "node:sqlite";
import { readDevice } from "../devices/devices.js";
import { deviceOffline } from "../devices/work-methods.js";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { IDLE_DEFAULT_MINUTES } from "./plan.js";
import { safeBotToken } from "./names.js";
import type { StartInput } from "./lifecycle.js";
import {
  freshToken,
  publicSession,
  readSessions,
  withSessions,
  writeSessions,
  type DesktopContext,
  type DesktopRecord,
  type PublicDesktop,
  type RemoteDesktop,
} from "./session.js";

const ACTION_ANSWER_MS = 60_000;
const TASK_ANSWER_MS = 600_000;

export function remoteDesktop(db: DatabaseSync): RemoteDesktop {
  const asks = deviceAsks(db);
  const nameOf = (device: string): string => readDevice(db, device)?.name ?? device;
  return {
    joined: (device) => {
      const row = readDevice(db, device);
      return row !== null && row.kind === "joined" && !row.revoked ? row.name : null;
    },
    online: (device) => asks.online(device),
    call: async (device, bot, name, args) => {
      if (!asks.online(device)) throw deviceOffline({ name: nameOf(device) });
      const pieces: string[] = [];
      const result = await asks.ask(
        device,
        "desktop.call",
        { bot, name, arguments: args },
        { timeoutMs: name === "task" ? TASK_ANSWER_MS : ACTION_ANSWER_MS, onPart: (part) => pieces.push(part.data) },
      );
      return { ok: result.ok, text: result.text, ...(result.image ? { imageBase64: pieces.join("") } : {}) };
    },
    stop: async (device, bot, remove) => {
      await asks.ask(device, "desktop.stop", { bot, remove });
    },
  };
}

function remoteLabel(botId: string): string {
  return `remote-desktop-${safeBotToken(botId)}`;
}

export async function remoteDeviceOf(ctx: DesktopContext, bot: string): Promise<string | null> {
  const session = (await readSessions(ctx.dataDir)).find((entry) => entry.bot === bot);
  return session?.backend === "remote" ? session.device : null;
}

export async function startRemoteDesktop(
  ctx: DesktopContext,
  input: StartInput,
  device: { readonly id: string; readonly name: string },
): Promise<PublicDesktop> {
  if (ctx.remote?.online(device.id) !== true) throw deviceOffline(device);
  return withSessions(async () => {
    const sessions = await readSessions(ctx.dataDir);
    const index = sessions.findIndex((session) => session.bot === input.bot);
    const existing = index >= 0 ? sessions[index] : undefined;
    if (existing !== undefined && existing.backend !== "remote" && existing.state === "running") {
      throw new MethodError("conflict", "this bot already has a desktop running here. Stop it first: classify desktop stop <bot>");
    }
    const kept = existing?.backend === "remote" && existing.device === device.id ? existing : undefined;
    const now = ctx.now().toISOString();
    const record: DesktopRecord = {
      bot: input.bot,
      device: device.id,
      state: "running",
      container: remoteLabel(input.bot),
      backend: "remote",
      takenOver: kept?.state === "running" ? kept.takenOver : false,
      network: input.network ?? existing?.network ?? "open",
      idleMinutes: input.idleMinutes ?? existing?.idleMinutes ?? IDLE_DEFAULT_MINUTES,
      startedAt: kept?.startedAt ?? now,
      lastUsedAt: now,
      viewHost: "127.0.0.1",
      viewPort: 0,
      viewToken: freshToken(),
      fallback: kept?.fallback ?? {},
      records: kept?.records ?? [],
    };
    const next = sessions.slice();
    if (index >= 0) next[index] = record;
    else next.push(record);
    await writeSessions(ctx.dataDir, next);
    return publicSession(record);
  });
}
