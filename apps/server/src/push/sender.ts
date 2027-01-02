import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { readBot, listBots } from "../bots/bots.js";
import { newestSeq } from "../db/database.js";
import { int } from "../db/rows.js";
import type { LogLevel } from "../daemon/log.js";
import type { Hub, Subscriber } from "../protocol/hub.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";
import type { ApnsClient, ApnsReply } from "./apns.js";
import { DESKTOP_ACTIVITY_TTL_MS, pushFor, type PushEvent, type PushMessage } from "./core.js";
import { readApnsKey, signJwt, type ApnsKey } from "./key.js";
import { readHidden } from "../prefs/prefs.js";
import { dropPushToken, listPushTargets } from "./tokens.js";

export interface PushSender {
  start(): void;
  checkKey(key: ApnsKey): Promise<void>;
  idle(): Promise<void>;
  close(): void;
}

interface PushDeps {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly secrets: SecretStore;
  readonly client: ApnsClient;
  readonly now: () => Date;
  readonly log: (level: LogLevel, event: string, fields: Readonly<Record<string, string>>) => void;
}

interface Signed {
  readonly fingerprint: string;
  readonly jwt: string;
  readonly signedAt: number;
  refused: boolean;
}

const JWT_TTL_MS = 40 * 60 * 1000;
const CHECK_TOKEN = "0".repeat(64);
const CHECK_TOPIC = "com.chaeyn.classify";
const GONE_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"]);

export function createPushSender(deps: PushDeps): PushSender {
  const { db, hub, client, now, log } = deps;
  const announced = new Set<string>();
  let queue: Promise<void> = Promise.resolve();
  let signed: Signed | null = null;
  let subscriber: Subscriber | null = null;

  const eventOf = (frame: EventFrame): PushEvent | null => {
    if (frame.event === "notice") return { kind: "notice", notice: frame.data };
    if (frame.event !== "approval") return null;
    const approval = frame.data;
    if (approval.state !== "pending") {
      announced.delete(approval.id);
      return null;
    }
    if (announced.has(approval.id)) return null;
    announced.add(approval.id);
    return { kind: "approval", approval, title: readBot(db, approval.bot)?.name ?? "Classify" };
  };

  const badge = (): number => {
    const hidden = new Set(readHidden(db));
    const unread = listBots(db).conversations.reduce((sum, conversation) => {
      if (conversation.kind === "team") return sum + conversation.unread;
      if (conversation.kind !== "main" || hidden.has(conversation.bot)) return sum;
      return sum + conversation.unread;
    }, 0);
    const row = db.prepare("SELECT count(*) AS n FROM approvals WHERE status = 'pending' AND expires_at > ?").get(now().toISOString());
    return unread + (row === undefined ? 0 : int(row, "n"));
  };

  const offer = (frame: EventFrame): void => {
    let messages: PushMessage[];
    try {
      const event = eventOf(frame);
      if (event === null) return;
      const targets = listPushTargets(db);
      if (targets.length === 0) return;
      messages = pushFor(event, {
        targets,
        viewing: hub.viewing(),
        desktopActive: hub.desktopActive(now().getTime(), DESKTOP_ACTIVITY_TTL_MS),
        badge: badge(),
      });
    } catch {
      log("error", "push failed", { message: "the push was not prepared" });
      return;
    }
    if (messages.length === 0) return;
    queue = queue.then(() => deliver(messages)).catch(() => undefined);
  };

  const jwtFor = (key: ApnsKey): Signed => {
    const fingerprint = createHash("sha256").update(JSON.stringify(key)).digest("hex");
    const at = now().getTime();
    if (signed !== null && signed.fingerprint === fingerprint && (signed.refused || at - signed.signedAt < JWT_TTL_MS)) return signed;
    signed = { fingerprint, jwt: signJwt(key, now()), signedAt: at, refused: false };
    return signed;
  };

  const settle = (message: PushMessage, reply: ApnsReply, current: Signed): void => {
    const device = message.target.device;
    const reason = reply.reason ?? "none";
    if (reply.status === 200) return;
    if (reply.status === 410 || (reply.reason !== null && GONE_REASONS.has(reply.reason))) {
      dropPushToken(db, device, message.target.token);
      log("info", "push token dropped", { device, status: String(reply.status), reason });
      return;
    }
    if (reply.status === 403) {
      current.refused = true;
      log("error", "push stopped", { status: "403", reason, message: "APNs refused the key; save the APNs key again" });
      return;
    }
    log("error", "push failed", { device, status: String(reply.status), reason });
  };

  const deliver = async (messages: readonly PushMessage[]): Promise<void> => {
    const key = await readApnsKey(deps.secrets);
    if (key === null) return;
    const current = jwtFor(key);
    for (const message of messages) {
      if (current.refused) return;
      let reply: ApnsReply;
      try {
        reply = await client.send({
          environment: message.target.environment,
          token: message.target.token,
          topic: message.target.topic,
          jwt: current.jwt,
          payload: JSON.stringify(message.payload),
        });
      } catch {
        log("error", "push failed", { device: message.target.device, message: "APNs did not answer" });
        continue;
      }
      settle(message, reply, current);
    }
  };

  return {
    start: () => {
      if (subscriber !== null) return;
      subscriber = {
        device: "",
        sentSeq: newestSeq(db),
        events: new Set(["notice", "approval"]),
        send: offer,
        close: () => undefined,
      };
      hub.add(subscriber);
    },
    checkKey: async (key) => {
      let reply: ApnsReply;
      try {
        reply = await client.send({
          environment: "production",
          token: CHECK_TOKEN,
          topic: CHECK_TOPIC,
          jwt: signJwt(key, now()),
          payload: JSON.stringify({ aps: {} }),
        });
      } catch {
        throw new MethodError("unavailable", "APNs check failed: APNs did not answer. Nothing was saved.");
      }
      if (reply.status === 403) {
        throw new MethodError("invalid_params", `APNs check failed: ${reply.reason ?? "the key was refused"}. Nothing was saved.`);
      }
      if (reply.status >= 500) {
        throw new MethodError("unavailable", `APNs check failed: APNs answered ${String(reply.status)}. Nothing was saved.`);
      }
      signed = null;
    },
    idle: () => queue,
    close: () => {
      if (subscriber !== null) hub.remove(subscriber);
      subscriber = null;
      client.close();
    },
  };
}
