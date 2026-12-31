import { parsePairingLink } from '../protocol';

export type PairLinkDecision =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'paired' }
  | { readonly kind: 'address'; readonly address: string; readonly code: string; readonly name: string }
  | { readonly kind: 'key'; readonly name: string }
  | { readonly kind: 'invalid' };

export const DEFAULT_PHONE_NAME = 'iPhone';

export function isPairLink(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === '') return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== 'classify:' && url.protocol !== 'maru:') return false;
  return url.hostname === 'pair' || url.pathname === '/pair';
}

export function decidePairLink(raw: string, paired: boolean): PairLinkDecision {
  if (paired && isPairLink(raw)) return { kind: 'paired' };
  const link = parsePairingLink(raw);
  if (!link) return isPairLink(raw) ? { kind: 'invalid' } : { kind: 'ignore' };
  const name = link.name?.trim() || DEFAULT_PHONE_NAME;
  if (link.kind === 'address') return { kind: 'address', address: link.address, code: link.code, name };
  return { kind: 'key', name };
}

export type ScanGate = {
  accept(payload: string): boolean;
  reset(): void;
};

export function createScanGate(options: { windowMs?: number; now?: () => number } = {}): ScanGate {
  const windowMs = options.windowMs ?? 1500;
  const now = options.now ?? (() => Date.now());
  let last: { payload: string; at: number } | null = null;
  return {
    accept(payload: string): boolean {
      const value = payload.trim();
      if (value === '') return false;
      const time = now();
      if (last && last.payload === value && time - last.at < windowMs) return false;
      last = { payload: value, at: time };
      return true;
    },
    reset() {
      last = null;
    },
  };
}

export type PairErrorKey =
  | 'pair.error.401'
  | 'pair.error.409'
  | 'pair.error.access'
  | 'pair.error.failed'
  | 'pair.error.notClassify'
  | 'pair.error.unreachable';

export type PairFailure = {
  readonly key: PairErrorKey;
  readonly params?: Readonly<Record<string, string | number>>;
};

export function mapPairStatus(status: number): PairFailure {
  if (status === 401) return { key: 'pair.error.401' };
  if (status === 409) return { key: 'pair.error.409' };
  if (status === 403 || (status >= 300 && status < 400)) return { key: 'pair.error.access', params: { status } };
  return { key: 'pair.error.failed', params: { status } };
}

export function mapPairNetworkError(message: string): PairFailure {
  return { key: 'pair.error.unreachable', params: { message } };
}

export function mapPairBodyError(status: number, type: string): PairFailure {
  return { key: 'pair.error.notClassify', params: { status, type } };
}
