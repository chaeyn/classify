import { networkInterfaces } from "node:os";

export interface NetworkAddress {
  readonly family: string;
  readonly address: string;
  readonly internal: boolean;
}

export type NetworkInterfaceMap = Readonly<
  Record<string, readonly NetworkAddress[] | undefined>
>;

const DEFAULT_DEBOUNCE_MS = 250;

function isLinkLocalAddress(address: string): boolean {
  const clean = (address.split("%")[0] ?? "").toLowerCase();
  if (clean.startsWith("169.254.")) return true;
  return /^fe[89ab][0-9a-f]:/.test(clean);
}

export function networkSignature(interfaces: NetworkInterfaceMap = networkInterfaces()): string {
  const rows: string[] = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.internal || isLinkLocalAddress(address.address)) continue;
      rows.push(`${name}|${address.family}|${address.address}|0`);
    }
  }
  return rows.sort().join("\n");
}

export interface WatchNetworkOptions {
  readonly intervalMs?: number;
  readonly debounceMs?: number;
  readonly read?: () => string;
}

export function watchNetwork(
  onChange: (next: string, previous: string) => void,
  options: WatchNetworkOptions = {},
): () => void {
  const read = options.read ?? (() => networkSignature());
  const intervalMs = options.intervalMs ?? 1_000;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  let committed = read();
  let latest = committed;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleFlush = () => {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, debounceMs);
    debounceTimer.unref();
  };
  const flush = () => {
    debounceTimer = null;
    const current = read();
    if (current !== latest) {
      latest = current;
      if (debounceMs > 0) {
        scheduleFlush();
        return;
      }
    }
    if (latest === committed) return;
    const before = committed;
    committed = latest;
    onChange(committed, before);
  };
  const timer = setInterval(() => {
    const next = read();
    if (next === latest) return;
    latest = next;
    if (debounceMs <= 0) {
      if (latest === committed) return;
      const before = committed;
      committed = latest;
      onChange(committed, before);
      return;
    }
    scheduleFlush();
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };
}
