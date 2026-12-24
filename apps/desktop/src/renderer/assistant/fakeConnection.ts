import type {
  ConnectionApi,
  ClassifyServerReach,
  ClassifyServerStatus,
  ClassifyServerView,
} from '../../shared/connection'

type FakeConnectionState =
  | 'off'
  | 'connected'
  | 'refused'
  | 'moved'
  | 'moved-ssh'
  | 'direct'
  | 'relay'
  | 'tailscale'
  | 'relay-limit'
  | 'pair-error'
  | 'move-error'

const MOVED_AT = '2026-01-02T03:04:05.000Z'

const REACH = { kind: 'address', url: 'wss://classify.example.com' } as const
const KEY_REACH: ClassifyServerReach = {
  kind: 'key',
  server: 'home',
  publicKey: 'test-key',
  relays: ['https://relay.example.com'],
}

function initialView(state: FakeConnectionState): ClassifyServerView {
  if (state === 'direct') {
    return {
      reach: KEY_REACH,
      status: { kind: 'connected' },
      path: { kind: 'direct', rtt: 12 },
    }
  }
  if (state === 'relay') {
    return {
      reach: KEY_REACH,
      status: { kind: 'connected' },
      path: { kind: 'relay', rtt: 48 },
    }
  }
  if (state === 'tailscale') {
    const reach: ClassifyServerReach = { kind: 'address', url: 'wss://100.101.102.103:8787' }
    return {
      reach,
      status: { kind: 'connected' },
      path: { kind: 'address', url: reach.url, rtt: 20 },
    }
  }
  if (state === 'relay-limit') {
    return {
      reach: KEY_REACH,
      status: {
        kind: 'reconnecting',
        retryInMs: 1000,
        reason: 'The relay reached its daily free limit.',
        relayLimit: { resetAt: '2026-01-02T03:04:05.000Z' },
      },
      path: null,
    }
  }
  if (state === 'connected' || state === 'move-error') {
    return {
      reach: REACH,
      status: { kind: 'connected' },
      path: { kind: 'address', url: REACH.url, rtt: 20 },
    }
  }
  if (state === 'refused') {
    return {
      reach: REACH,
      status: {
        kind: 'refused',
        code: 'revoked',
        reason: 'This device was revoked on the server. Pair it again to reconnect.',
      },
    }
  }
  if (state === 'moved' || state === 'moved-ssh') {
    return {
      reach: REACH,
      status: {
        kind: 'moved',
        moved: {
          name: 'Home server',
          address: state === 'moved' ? 'wss://home.example.com' : null,
          at: MOVED_AT,
        },
      },
    }
  }
  return { reach: null, status: { kind: 'off' } }
}

export function createFakeConnection(state: FakeConnectionState): ConnectionApi {
  let view = initialView(state)
  const listeners = new Set<(next: ClassifyServerView) => void>()
  const set = (next: ClassifyServerView) => {
    view = next
    for (const listener of listeners) listener(next)
    return next
  }
  return {
    classifyServer: {
      get: async () => view,
      pair: async ({ url }) =>
        state === 'pair-error'
          ? { ok: false as const, error: 'The pairing code is unknown, used, or expired.' }
          : {
              ok: true,
              view: set({ reach: { kind: 'address', url }, status: { kind: 'connected' } }),
            },
      remove: async () => set({ reach: null, status: { kind: 'off' } }),
      move: async (reach) =>
        state === 'move-error'
          ? { ok: false as const, error: 'Could not reach the server: connection refused.' }
          : { ok: true, view: set({ reach, status: { kind: 'connected' } }) },
      onChange: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      onRtt: () => () => undefined,
    },
  }
}

export function fakeServerStatus(query: URLSearchParams): ClassifyServerStatus {
  const wanted = query.get('fakeConnection')
  return wanted === 'off' ||
    wanted === 'refused' ||
    wanted === 'moved' ||
    wanted === 'moved-ssh' ||
    wanted === 'relay-limit'
    ? initialView(wanted).status
    : { kind: 'connected' }
}

export function fakeConnectionState(query: URLSearchParams): FakeConnectionState {
  const wanted = query.get('fakeConnection')
  if (
    wanted === 'off' ||
    wanted === 'connected' ||
    wanted === 'refused' ||
    wanted === 'moved' ||
    wanted === 'moved-ssh' ||
    wanted === 'direct' ||
    wanted === 'relay' ||
    wanted === 'tailscale' ||
    wanted === 'relay-limit' ||
    wanted === 'pair-error' ||
    wanted === 'move-error'
  ) {
    return wanted
  }
  return query.get('fakeServer') === '1' ? 'connected' : 'off'
}
