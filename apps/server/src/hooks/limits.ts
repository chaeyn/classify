export const RATE_LIMIT = 30;
export const RATE_WINDOW_MS = 60_000;
export const SEEN_TTL_MS = 600_000;
export const SEEN_LIMIT = 256;

type Admission = { readonly ok: true } | { readonly ok: false; readonly retryAfterSeconds: number };

export interface HookLimits {
  admit(hookId: string, nowMs: number): Admission;
  seen(hookId: string, delivery: string, nowMs: number): boolean;
  remember(hookId: string, delivery: string, nowMs: number): void;
  forget(hookId: string): void;
}

export function createHookLimits(): HookLimits {
  const stamps = new Map<string, number[]>();
  const deliveries = new Map<string, Map<string, number>>();

  const recent = (hookId: string, nowMs: number): Map<string, number> => {
    const kept = deliveries.get(hookId) ?? new Map<string, number>();
    if (!deliveries.has(hookId)) deliveries.set(hookId, kept);
    for (const [delivery, at] of kept) {
      if (nowMs - at < SEEN_TTL_MS) break;
      kept.delete(delivery);
    }
    return kept;
  };

  return {
    admit(hookId, nowMs) {
      const kept = (stamps.get(hookId) ?? []).filter((at) => nowMs - at < RATE_WINDOW_MS);
      stamps.set(hookId, kept);
      const oldest = kept[0];
      if (kept.length >= RATE_LIMIT && oldest !== undefined) {
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - nowMs) / 1000)) };
      }
      kept.push(nowMs);
      return { ok: true };
    },
    seen(hookId, delivery, nowMs) {
      return recent(hookId, nowMs).has(delivery);
    },
    remember(hookId, delivery, nowMs) {
      const kept = recent(hookId, nowMs);
      kept.delete(delivery);
      kept.set(delivery, nowMs);
      if (kept.size <= SEEN_LIMIT) return;
      const oldest = kept.keys().next().value;
      if (oldest !== undefined) kept.delete(oldest);
    },
    forget(hookId) {
      stamps.delete(hookId);
      deliveries.delete(hookId);
    },
  };
}
