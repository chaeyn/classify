import type { Reach } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";
import { DEFAULT_PORT } from "../daemon/paths.js";

export interface PrimaryAddress {
  readonly origin: string;
  readonly httpOrigin: string;
  readonly socketUrl: string;
}

const SCHEMES: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["http:", ["http:", "ws:"]],
  ["https:", ["https:", "wss:"]],
  ["ws:", ["http:", "ws:"]],
  ["wss:", ["https:", "wss:"]],
]);

export function parsePrimary(text: string): PrimaryAddress {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new DaemonError("invalid-params", "--join takes the main device's URL, such as https://classify.example.com");
  }
  const schemes = SCHEMES.get(url.protocol);
  if (schemes === undefined) throw new DaemonError("invalid-params", "--join takes an http, https, ws, or wss URL");
  const extra = url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "";
  if (extra || (url.pathname !== "/" && url.pathname !== "")) {
    throw new DaemonError("invalid-params", "--join takes a host and an optional port, with no path");
  }
  const [http, ws] = schemes;
  return {
    origin: `${url.protocol}//${url.host}`,
    httpOrigin: `${http}//${url.host}`,
    socketUrl: `${ws}//${url.host}/`,
  };
}

export function parseJoinReach(text: string): Reach {
  const ssh = /^ssh:([^:\s]+)(?::(\d{1,5}))?$/.exec(text);
  if (ssh?.[1] !== undefined) {
    const port = ssh[2] === undefined ? DEFAULT_PORT : Number(ssh[2]);
    if (port < 1 || port > 65_535) throw new DaemonError("invalid-params", `${text} has no valid port`);
    return { kind: "ssh", host: ssh[1], port };
  }
  return { kind: "address", url: parsePrimary(text).socketUrl };
}

export function reachText(reach: Reach): string {
  if (reach.kind === "ssh") return `ssh:${reach.host}:${String(reach.port)}`;
  if (reach.kind === "key") return `maru://${reach.server}`;
  return parsePrimary(reach.url).origin;
}
