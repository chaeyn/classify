import type { KeyObject } from "node:crypto";
import type { MovedTo, Reach } from "@chaeyn/classify-protocol";
import { startSshForward } from "@chaeyn/classify-runner";
import { DaemonError } from "../daemon/errors.js";
import { PrimaryLink } from "../join/link.js";

const DIAL_MS = 30_000;

export interface Dialed {
  readonly url: string;
  readonly stop: () => void;
}

export type DialReach = (reach: Reach) => Promise<Dialed>;

export async function dialReach(reach: Reach, ssh?: string): Promise<Dialed> {
  if (reach.kind === "address") return { url: reach.url, stop: () => undefined };
  if (reach.kind === "key") {
    throw new DaemonError("invalid-params", "a key reach connects through its relay");
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      forward.stop();
      reject(new DaemonError("unreachable", last));
    }, DIAL_MS);
    let last = `ssh to ${reach.host} did not answer`;
    const forward = startSshForward({
      host: reach.host,
      port: reach.port,
      ...(ssh === undefined ? {} : { ssh }),
      onStatus: (status) => {
        if (status.kind === "down") last = status.reason;
        if (status.kind !== "up") return;
        clearTimeout(timer);
        resolve({
          url: `ws://127.0.0.1:${String(status.port)}/`,
          stop: () => {
            forward.stop();
          },
        });
      },
    });
  });
}

export type LinkHeaders = (url: string) => Readonly<Record<string, string>> | undefined;

interface DeviceIdentity {
  readonly device: string;
  readonly privateKey: KeyObject;
}

export async function connectAs(
  url: string,
  identity: DeviceIdentity,
  headers?: LinkHeaders,
): Promise<PrimaryLink> {
  let settle: (error: Error | null) => void = () => undefined;
  const settled = new Promise<Error | null>((resolve) => {
    settle = resolve;
  });
  const link = new PrimaryLink({
    socketUrl: url,
    device: identity.device,
    privateKey: identity.privateKey,
    lastSeq: null,
    log: () => undefined,
    onSeq: () => undefined,
    ...(headers === undefined ? {} : { headers }),
    onConnected: () => {
      settle(null);
    },
    onHalted: (state, moved) => {
      settle(
        new DaemonError(
          "refused",
          moved === null
            ? `${url} refused this device (${state})`
            : movedText(moved),
        ),
      );
    },
  });
  const timer = setTimeout(() => {
    settle(new DaemonError("unreachable", `${url} did not answer`));
  }, DIAL_MS);
  link.start();
  const error = await settled;
  clearTimeout(timer);
  if (error === null) return link;
  await link.stop();
  throw error;
}

export async function checkReach(
  reach: Reach,
  identity: DeviceIdentity,
  dial: DialReach = dialReach,
  headers?: LinkHeaders,
): Promise<void> {
  const dialed = await dial(reach);
  try {
    await (await connectAs(dialed.url, identity, headers)).stop();
  } finally {
    dialed.stop();
  }
}

function movedText(moved: MovedTo): string {
  return `the main device moved to ${moved.name} on ${moved.at.slice(0, 10)}`;
}
