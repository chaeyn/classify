import { parseJson } from "@chaeyn/classify-protocol";
import type { CommandRunner } from "../secrets/command.js";

interface Served {
  readonly host: string;
  readonly port: number;
  readonly to: number;
}

export interface Tailnet {
  readonly host: string | null;
  readonly serves: readonly Served[];
}

export const noTailnet = (): Promise<Tailnet | null> => Promise.resolve(null);

export async function readTailnet(run: CommandRunner): Promise<Tailnet | null> {
  const status = await tailscaleJson(run, ["status", "--json"]);
  if (status === null) return null;
  const self = field(status, "Self");
  const dnsName = self === null ? null : field(self, "DNSName");
  const host =
    typeof dnsName === "string" && dnsName !== ""
      ? dnsName.replace(/\.$/, "")
      : null;
  const serve = await tailscaleJson(run, ["serve", "status", "--json"]);
  return { host, serves: serve === null ? [] : parseServes(serve) };
}

function parseServes(status: unknown): Served[] {
  const web = field(status, "Web");
  if (web === null || typeof web !== "object") return [];
  return Object.entries(web).flatMap(([key, entry]) => {
    const match = /^(.+):(\d+)$/.exec(key);
    const handlers = field(entry, "Handlers");
    const proxy = handlers === null ? null : field(field(handlers, "/"), "Proxy");
    const to = typeof proxy === "string" ? loopbackPort(proxy) : null;
    if (match?.[1] === undefined || match[2] === undefined || to === null)
      return [];
    return [{ host: match[1], port: Number(match[2]), to }];
  });
}

function servedUrl(host: string, port: number): string {
  return port === 443 ? `wss://${host}` : `wss://${host}:${String(port)}`;
}

function serveCommand(port: number, to: number): string {
  return `tailscale serve --bg --https=${String(port)} http://127.0.0.1:${String(to)}`;
}

export interface Exposure {
  readonly source: { readonly name: string; readonly port: number; readonly tailnet: Tailnet | null };
  readonly target: { readonly name: string; readonly port: number; readonly tailnet: Tailnet | null };
}

export function exposureNotes({ source, target }: Exposure): string[] {
  return servesOf(source).flatMap((served) => {
    const intro = `Apps reach ${source.name} at ${servedUrl(served.host, served.port).replace(/^wss/, "https")} through tailscale serve.`;
    const command = serveCommand(served.port, target.port);
    if (target.tailnet === null)
      return [
        `${intro} ${target.name} does not run Tailscale, so apps cannot follow. Install Tailscale on ${target.name}, sign in to the same tailnet, then run there: ${command}`,
      ];
    const same = target.tailnet.serves.some(
      (entry) => entry.port === served.port && entry.to === target.port,
    );
    return same
      ? []
      : [`${intro} ${target.name} does not serve it. Run on ${target.name}: ${command}`];
  });
}

export function appAddress({ source, target }: Exposure): string | null {
  const served = servesOf(source)[0];
  const host = target.tailnet?.host ?? null;
  return served === undefined || host === null ? null : servedUrl(host, served.port);
}

function servesOf(side: Exposure["source"]): readonly Served[] {
  return side.tailnet?.serves.filter((served) => served.to === side.port) ?? [];
}

function loopbackPort(proxy: string): number | null {
  let url: URL;
  try {
    url = new URL(proxy);
  } catch {
    return null;
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return url.port === "" ? null : Number(url.port);
}

async function tailscaleJson(
  run: CommandRunner,
  args: readonly string[],
): Promise<unknown> {
  try {
    const result = await run("tailscale", args);
    if (result.status !== 0) return null;
    const json = parseJson(result.stdout.toString("utf8"));
    return json.ok ? json.value : null;
  } catch {
    return null;
  }
}

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || !Object.hasOwn(value, key))
    return null;
  return (value as Record<string, unknown>)[key] ?? null;
}
