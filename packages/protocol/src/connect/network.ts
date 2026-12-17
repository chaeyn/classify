import { networkInterfaces } from "node:os";

export interface NetworkAddress {
  readonly family: string;
  readonly address: string;
  readonly internal: boolean;
}

export type NetworkInterfaceMap = Readonly<
  Record<string, readonly NetworkAddress[] | undefined>
>;

export function networkSignature(interfaces: NetworkInterfaceMap = networkInterfaces()): string {
  const rows: string[] = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      rows.push(`${name}|${address.family}|${address.address}|${address.internal ? "1" : "0"}`);
    }
  }
  return rows.sort().join("\n");
}

export interface WatchNetworkOptions {
  readonly intervalMs?: number;
  readonly read?: () => string;
}

export function watchNetwork(
  onChange: (next: string, previous: string) => void,
  options: WatchNetworkOptions = {},
): () => void {
  const read = options.read ?? (() => networkSignature());
  const intervalMs = options.intervalMs ?? 1_000;
  let previous = read();
  const timer = setInterval(() => {
    const next = read();
    if (next === previous) return;
    const before = previous;
    previous = next;
    onChange(next, before);
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
