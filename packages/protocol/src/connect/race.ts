import { randomBytes } from "node:crypto";
import { PATH_RANK, type ConnectPathKind, type ConnectSession } from "./session.js";
import type { ConnectStream } from "./stream.js";

export interface AttachPathOptions {
  readonly rank?: number;
  readonly kind?: ConnectPathKind;
  readonly pingTimeoutMs?: number;
  readonly token?: Uint8Array;
}

export async function attachPath(
  session: ConnectSession,
  stream: ConnectStream,
  options: AttachPathOptions = {},
): Promise<number | null> {
  const rank = options.rank ?? PATH_RANK.relay;
  const kind = options.kind ?? "relay";
  let id: number;
  try {
    id = await session.attach(stream, { rank, kind });
  } catch {
    return null;
  }
  const token = options.token ?? new Uint8Array(randomBytes(8));
  const pong = session.waitForPong(token, options.pingTimeoutMs ?? 5_000);
  try {
    session.ping(token);
  } catch {
    session.dropPath(id, 1006, "ping failed");
    return null;
  }
  if (await pong) return id;
  session.dropPath(id, 1006, "ping timed out");
  return null;
}