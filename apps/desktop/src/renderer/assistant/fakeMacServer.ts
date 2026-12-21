import type { CliLink, MacServerApi, MacServerStatus, MacServerView } from '../../shared/mac-server'

const VERSION = '20261204.1.0'
const LINK = '/Users/test/.local/bin/classify'

const STATUSES = {
  copying: { kind: 'working', step: 'copy', version: VERSION },
  updating: { kind: 'working', step: 'swap', version: VERSION },
  connecting: { kind: 'working', step: 'connect', version: VERSION },
  waiting: { kind: 'waiting', version: VERSION, workers: 2 },
  failed: {
    kind: 'failed',
    step: 'start',
    reason: 'classify service install failed: launchctl bootstrap gui/501 returned 5.',
  },
  ready: { kind: 'ready', version: VERSION, role: 'main', newer: false },
  joined: { kind: 'ready', version: VERSION, role: 'joined', newer: false },
  mismatch: { kind: 'mismatch' },
  off: { kind: 'off' },
} as const satisfies Record<string, MacServerStatus>

export type FakeMacServerMode = keyof typeof STATUSES

const CLI = {
  linked: { kind: 'linked', path: LINK },
  missing: { kind: 'missing', path: LINK },
  'not-on-path': { kind: 'not-on-path', path: LINK },
  shadowed: { kind: 'shadowed', path: LINK, first: '/opt/homebrew/bin/classify' },
  foreign: { kind: 'foreign', path: LINK },
} as const satisfies Record<string, CliLink>

export type FakeMacCliMode = keyof typeof CLI

function pick<T extends object>(table: T, key: string | null): keyof T | null {
  return key !== null && Object.hasOwn(table, key) ? (key as keyof T) : null
}

function fakeMacServerMode(query: URLSearchParams): FakeMacServerMode | null {
  return pick(STATUSES, query.get('fakeMacServer'))
}

export function createFakeMacServer(
  mode: FakeMacServerMode,
  cliMode: FakeMacCliMode = 'linked',
): MacServerApi {
  const listeners = new Set<(view: MacServerView) => void>()
  let view: MacServerView = {
    status: STATUSES[mode],
    run: mode !== 'off',
    cli: mode === 'off' ? null : CLI[cliMode],
  }
  const set = (next: Partial<MacServerView>) => {
    view = { ...view, ...next }
    for (const listener of listeners) listener(view)
  }
  return {
    view: async () => view,
    retry: async () => set({ status: STATUSES.ready }),
    rejoin: async () => {
      set({ status: STATUSES.joined })
      return { ok: true }
    },
    setRun: async (run) => {
      set({ run, status: run ? STATUSES.ready : STATUSES.off })
      return { ok: true }
    },
    linkCli: async () => {
      set({ cli: CLI.linked })
      return { ok: true }
    },
    addToPath: async () => {
      set({ cli: CLI.linked })
      return { ok: true }
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function fakeMacServerFor(query: URLSearchParams): MacServerApi | null {
  const mode = fakeMacServerMode(query)
  if (mode === null) return null
  return createFakeMacServer(mode, pick(CLI, query.get('fakeMacCli')) ?? 'linked')
}
