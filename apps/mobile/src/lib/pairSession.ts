export type PairSession =
  | { readonly kind: 'address'; readonly address: string; readonly code: string; readonly name: string }
  | { readonly kind: 'key'; readonly name: string }
  | { readonly kind: 'invalid' };

type Listener = (session: PairSession) => void;

const pending: PairSession[] = [];
const listeners = new Set<Listener>();

export function setPairSession(session: PairSession): boolean {
  if (listeners.size === 0) {
    pending.push(session);
    return false;
  }
  for (const listener of listeners) listener(session);
  return true;
}

export function subscribePairSession(listener: Listener): () => void {
  listeners.add(listener);
  while (pending.length > 0) {
    const next = pending.shift();
    if (next) listener(next);
  }
  return () => {
    listeners.delete(listener);
  };
}
