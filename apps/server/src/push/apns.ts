import { connect, constants, type ClientHttp2Session } from "node:http2";
import type { PushEnvironment } from "@chaeyn/maru-protocol";

export type ApnsOrigins = Readonly<Record<PushEnvironment, string>>;

export const APPLE_ORIGINS: ApnsOrigins = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

export interface ApnsRequest {
  readonly environment: PushEnvironment;
  readonly token: string;
  readonly topic: string;
  readonly jwt: string;
  readonly payload: string;
}

export interface ApnsReply {
  readonly status: number;
  readonly reason: string | null;
}

export interface ApnsClient {
  send(request: ApnsRequest): Promise<ApnsReply>;
  close(): void;
}

const REQUEST_TIMEOUT_MS = 15_000;

export function createApnsClient(origins: ApnsOrigins): ApnsClient {
  const sessions = new Map<string, ClientHttp2Session>();
  const forget = (origin: string, session: ClientHttp2Session): void => {
    if (sessions.get(origin) === session) sessions.delete(origin);
  };
  const sessionFor = (origin: string): ClientHttp2Session => {
    const open = sessions.get(origin);
    if (open !== undefined && !open.closed && !open.destroyed) return open;
    const session = connect(origin);
    session.unref();
    session.on("error", () => {
      forget(origin, session);
    });
    session.on("goaway", () => {
      forget(origin, session);
      session.close();
    });
    session.on("close", () => {
      forget(origin, session);
    });
    sessions.set(origin, session);
    return session;
  };
  return {
    send: (request) =>
      new Promise<ApnsReply>((resolve, reject) => {
        let stream;
        try {
          stream = sessionFor(origins[request.environment]).request({
            ":method": "POST",
            ":path": `/3/device/${request.token}`,
            authorization: `bearer ${request.jwt}`,
            "apns-topic": request.topic,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "content-type": "application/json",
          });
        } catch {
          reject(new Error("APNs did not answer"));
          return;
        }
        let status = 0;
        const chunks: Buffer[] = [];
        stream.setTimeout(REQUEST_TIMEOUT_MS, () => {
          stream.close(constants.NGHTTP2_CANCEL);
        });
        stream.on("response", (headers) => {
          status = Number(headers[":status"]);
        });
        stream.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        stream.on("error", () => undefined);
        stream.on("close", () => {
          if (status === 0) reject(new Error("APNs did not answer"));
          else resolve({ status, reason: reasonOf(Buffer.concat(chunks)) });
        });
        stream.end(request.payload);
      }),
    close: () => {
      for (const session of sessions.values()) session.close();
      sessions.clear();
    },
  };
}

function reasonOf(body: Buffer): string | null {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || !("reason" in parsed)) return null;
    const { reason } = parsed;
    return typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason) ? reason : null;
  } catch {
    return null;
  }
}
