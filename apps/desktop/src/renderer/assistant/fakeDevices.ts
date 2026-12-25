import { formatAddressPairingLink, formatPairingLink, type Move } from '@chaeyn/classify-protocol'
import {
  parsePairingInput,
  type ServerDevice,
  type ServerDeviceCapacity,
  type ServerDevicesApi,
} from '../../shared/server-devices'
import type {
  MainDeviceCheck,
  MainDeviceView,
  ServerDevicesSnapshot,
  ServerMachine,
  ServerMachinePart,
} from '../../shared/server-devices'

type FakeDevicesMode =
  | 'ready'
  | 'blocked'
  | 'moving'
  | 'reconnect-failed'
  | 'moved'
  | 'moved-far'
  | 'computer'
  | 'computer-ready'
  | 'merged'
  | 'stale'
  | 'app-only'
  | 'cua-warning'
  | 'unmerged'
  | 'pair-key'

const AT = '2026-01-02T03:04:05.000Z'
const VERSION = '20261204.1.0'
const REPORTED_AT = new Date().toISOString()
const GIB = 1024 ** 3

const SERVER_CAPACITY: ServerDeviceCapacity = {
  cores: 8,
  load: 2.6,
  totalMemory: 16 * GIB,
  freeMemory: 7 * GIB,
  workers: 2,
  reportedAt: REPORTED_AT,
  gpus: [],
  storage: { totalBytes: 512 * GIB, freeBytes: 220 * GIB },
}

const GPU_CAPACITY: ServerDeviceCapacity = {
  cores: 16,
  load: 9.6,
  totalMemory: 64 * GIB,
  freeMemory: 22 * GIB,
  workers: 4,
  reportedAt: REPORTED_AT,
  gpus: [
    {
      name: 'NVIDIA RTX 4090',
      utilizationPct: 37,
      memoryTotalBytes: 24 * GIB,
      memoryUsedBytes: 9 * GIB,
    },
    {
      name: 'NVIDIA RTX 4090',
      utilizationPct: 12,
      memoryTotalBytes: 24 * GIB,
      memoryUsedBytes: 4 * GIB,
    },
  ],
  storage: { totalBytes: 2 * 1024 * GIB, freeBytes: 900 * GIB },
}

const MAC_CAPACITY: ServerDeviceCapacity = {
  cores: 10,
  load: 1.2,
  totalMemory: 32 * GIB,
  freeMemory: 11 * GIB,
  workers: 1,
  reportedAt: REPORTED_AT,
  gpus: [],
  storage: { totalBytes: 1024 * GIB, freeBytes: 430 * GIB },
}

const part = (
  patch: Partial<ServerMachinePart> & Pick<ServerMachinePart, 'id' | 'kind'>,
): ServerMachinePart => ({
  lastSeenAt: AT,
  state: 'online',
  version: VERSION,
  sshAlias: null,
  ...patch,
})

const PRIMARY_MACHINE: ServerMachine = {
  id: 'm-primary',
  name: 'Home server',
  merged: false,
  state: 'online',
  version: VERSION,
  self: false,
  app: null,
  daemon: part({ id: 'dev-primary', kind: 'primary', capacity: SERVER_CAPACITY }),
}

const GPU_MACHINE: ServerMachine = {
  id: 'm-gpu',
  name: 'GPU box',
  merged: false,
  state: null,
  version: null,
  self: false,
  app: null,
  daemon: part({
    id: 'dev-gpu',
    kind: 'ssh',
    state: null,
    version: null,
    sshAlias: 'gpu-box',
    capacity: GPU_CAPACITY,
  }),
}

const STALE_AT = '2020-01-01T00:00:00.000Z'

function reportedAt(
  capacity: ServerDeviceCapacity | null | undefined,
  at: string,
): ServerDeviceCapacity | null | undefined {
  return capacity ? { ...capacity, reportedAt: at } : capacity
}

const STALE_PRIMARY_MACHINE: ServerMachine = {
  ...PRIMARY_MACHINE,
  daemon: PRIMARY_MACHINE.daemon
    ? { ...PRIMARY_MACHINE.daemon, capacity: reportedAt(SERVER_CAPACITY, STALE_AT) }
    : null,
}

const STALE_GPU_MACHINE: ServerMachine = {
  ...GPU_MACHINE,
  daemon: GPU_MACHINE.daemon
    ? { ...GPU_MACHINE.daemon, capacity: reportedAt(GPU_CAPACITY, STALE_AT) }
    : null,
}

const MERGED_MAC: ServerMachine = {
  id: 'm-mac',
  name: 'mac',
  merged: true,
  state: 'online',
  version: VERSION,
  self: true,
  app: part({ id: 'dev-app', kind: 'client' }),
  daemon: part({ id: 'dev-mac', kind: 'joined', capacity: MAC_CAPACITY }),
}

const APP_ONLY_MAC: ServerMachine = {
  id: 'm-app-only',
  name: 'Classify (desktop)',
  merged: false,
  state: 'online',
  version: VERSION,
  self: true,
  app: part({ id: 'dev-app', kind: 'client' }),
  daemon: null,
}

const UNMERGED_DAEMON: ServerMachine = {
  id: 'dev-mac',
  name: 'mac',
  merged: false,
  state: 'online',
  version: VERSION,
  self: false,
  app: null,
  daemon: part({ id: 'dev-mac', kind: 'joined', capacity: MAC_CAPACITY }),
}

function machinesFor(mode: FakeDevicesMode): ServerMachine[] | null {
  switch (mode) {
    case 'merged':
    case 'cua-warning':
      return [PRIMARY_MACHINE, MERGED_MAC, GPU_MACHINE]
    case 'stale':
      return [STALE_PRIMARY_MACHINE, MERGED_MAC, STALE_GPU_MACHINE]
    case 'app-only':
      return [PRIMARY_MACHINE, APP_ONLY_MAC]
    case 'unmerged':
      return [PRIMARY_MACHINE, UNMERGED_DAEMON, APP_ONLY_MAC]
    default:
      return null
  }
}

const row = (patch: Partial<ServerDevice> & Pick<ServerDevice, 'id' | 'kind' | 'name'>) => ({
  sshAlias: null,
  pairedAt: AT,
  lastSeenAt: AT,
  online: true,
  self: false,
  ...patch,
})

const DEVICES: readonly ServerDevice[] = [
  row({
    id: 'dev-primary',
    kind: 'primary',
    name: 'Home server',
    capacity: SERVER_CAPACITY,
  }),
  row({ id: 'dev-gpu', kind: 'ssh', name: 'GPU box', sshAlias: 'gpu-box', capacity: GPU_CAPACITY }),
  row({ id: 'dev-laptop', kind: 'joined', name: 'Laptop', capacity: MAC_CAPACITY }),
  row({ id: 'dev-app', kind: 'client', name: 'Classify (desktop)', self: true }),
]

const CHECK: MainDeviceCheck = {
  blockers: [],
  notes: ['The app on Laptop does not follow by itself. It asks once before it switches.'],
  signIns: [
    {
      name: 'claude',
      source: { version: '2.1.0', signedIn: true },
      target: { version: '2.1.0', signedIn: false },
      signInAfter: true,
    },
    {
      name: 'codex',
      source: { version: '0.40.0', signedIn: true },
      target: { version: '0.40.0', signedIn: true },
      signInAfter: false,
    },
  ],
  secrets: { carry: false, lost: ['Model account OpenAI key', 'Connection GitHub', 'Hook deploy'] },
  folders: [
    {
      path: '/home/test/Classify Vault',
      kind: 'vault',
      fix: `tar -C /home/test -cf - 'Classify Vault' | ssh gpu-box "mkdir -p /home/test && tar -C /home/test -xf -"`,
    },
    {
      path: '/home/test/code/site',
      kind: 'work',
      fix: 'tar -C /home/test/code -cf - site | ssh gpu-box "mkdir -p /home/test/code && tar -C /home/test/code -xf -"',
    },
  ],
  ssh: [
    {
      device: 'dev-build',
      name: 'Build box',
      host: 'build-box',
      reached: true,
      reason: null,
      fix: null,
    },
    {
      device: 'dev-test',
      name: 'Test box',
      host: 'test-box',
      reached: false,
      reason: 'test@test-box: Permission denied (publickey).',
      fix: 'On GPU box, run ssh-copy-id test-box, or copy the key this computer uses for test-box to GPU box.',
    },
  ],
}

const BLOCKED: MainDeviceCheck = {
  ...CHECK,
  blockers: [
    { on: 'source', text: 'Turn 4f2a… is running. Wait for it or stop it.' },
    {
      on: 'target',
      text: 'tmux on GPU box is 3.0. Classify needs 3.2 or newer.',
      fix: 'sudo apt install tmux',
    },
  ],
}

function moveOf(phase: Move['phase']): Move {
  return {
    id: 'move-1',
    target: { device: 'dev-gpu', name: 'GPU box' },
    reach: { kind: 'ssh', host: 'gpu-box', port: 8787 },
    phase,
    startedAt: AT,
    handedOverAt: phase === 'handed-over' ? AT : null,
    keepUntil: phase === 'handed-over' ? '2026-01-09T03:04:05.000Z' : null,
    reason: null,
  }
}

export function createFakeDevices(mode: FakeDevicesMode): ServerDevicesApi {
  const listeners = new Set<(snapshot: ServerDevicesSnapshot) => void>()
  let granted = mode === 'computer-ready'
  const after = mode === 'moved' || mode === 'moved-far'
  let main: MainDeviceView = {
    reach:
      mode === 'pair-key'
        ? {
            kind: 'key',
            server: 'abcdefghijklmnopqrstuvwxyz',
            publicKey: 'MCowBQYDK2VwAyEA',
            relays: ['https://relay.example.com'],
          }
        : { kind: 'address', url: 'wss://maru-home-primary.example.com:8443' },
    previous:
      mode === 'moved'
        ? { kind: 'address', url: 'ws://127.0.0.1:8787' }
        : mode === 'moved-far'
          ? { kind: 'address', url: 'wss://classify.example.com' }
          : null,
    handover: after
      ? { device: 'dev-laptop', name: 'Laptop', at: AT, keepUntil: '2099-01-09T03:04:05.000Z' }
      : null,
    move: null,
  }
  let devices: readonly ServerDevice[] = DEVICES
  let machines = machinesFor(mode)
  const snapshot = (): ServerDevicesSnapshot => ({
    state: 'ready',
    devices,
    machines,
    main,
  })
  const push = (move: Move | null) => {
    main = { ...main, move }
    for (const listener of listeners) listener(snapshot())
  }
  const emit = () => {
    for (const listener of listeners) listener(snapshot())
  }
  return {
    snapshot: async () => snapshot(),
    add: async () => ({ ok: true }),
    rename: async () => ({ ok: true }),
    createPairing: async (input) => {
      const parsed = parsePairingInput(input)
      if (!parsed.ok) return parsed
      const { name, address } = parsed.input
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
      const code = 'ABCDE-FGHJK'
      if (address !== undefined) {
        return {
          ok: true,
          kind: 'address',
          expiresAt,
          link: formatAddressPairingLink({ address, code, name }, { scheme: 'classify' }),
        }
      }
      return {
        ok: true,
        kind: 'key',
        expiresAt,
        link: formatPairingLink(
          {
            server: 'abcdefghijklmnopqrstuvwxyz',
            publicKey: 'MCowBQYDK2VwAyEA',
            relay: 'https://relay.example.com',
            code,
            name,
          },
          { scheme: 'classify' },
        ),
      }
    },
    revoke: async () => ({ ok: true }),
    revokeMachine: async (id) => {
      if (machines) {
        machines = machines.filter((machine) => machine.id !== id)
        emit()
      }
      return { ok: true }
    },
    stopDaemon: async (id) => {
      if (machines) {
        machines = machines.flatMap((machine) => {
          if (machine.id !== id) return [machine]
          if (!machine.app) return []
          return [
            {
              ...machine,
              merged: false,
              daemon: null,
            },
          ]
        })
        emit()
      }
      return { ok: true }
    },
    refresh: async () => {
      const at = new Date().toISOString()
      const freshen = (capacity: ServerDeviceCapacity | null | undefined) =>
        reportedAt(capacity, at)
      const online = mode === 'stale'
      const part = (entry: ServerMachinePart | null): ServerMachinePart | null =>
        entry
          ? {
              ...entry,
              state: online ? 'online' : entry.state,
              capacity: freshen(entry.capacity),
            }
          : null
      devices = devices.map((device) => ({ ...device, capacity: freshen(device.capacity) }))
      if (machines) {
        machines = machines.map((machine) => ({
          ...machine,
          state: online ? 'online' : machine.state,
          app: part(machine.app),
          daemon: part(machine.daemon),
        }))
      }
      emit()
      return { ok: true }
    },
    check: async () => ({ ok: true, check: mode === 'blocked' ? BLOCKED : CHECK }),
    async move() {
      push(moveOf('locked'))
      setTimeout(() => push(moveOf('carried')), 30)
      if (mode !== 'moving') setTimeout(() => push(moveOf('handed-over')), 60)
      return { ok: true, move: moveOf('locked') }
    },
    reconnect: async () =>
      mode === 'reconnect-failed'
        ? { ok: false, error: 'ssh to gpu-box did not open within 20 s.' }
        : { ok: true },
    tally: async () => ({
      ok: true,
      tally: {
        bots: [
          { id: 'bot-ops', name: 'Ops' },
          { id: 'bot-notes', name: 'Notes' },
        ],
        conversations: 6,
        routines: 3,
        skills: 4,
      },
    }),
    test: async () => ({ ok: true, reply: 'Hello from GPU box. Everything is here.' }),
    computer: async (device) => {
      if (mode === 'cua-warning' && device === 'dev-mac') {
        return {
          ok: true,
          installed: true,
          version: '0.59.0',
          pinned: false,
          accessibility: 'granted',
          screenRecording: 'granted',
          reason: null,
        }
      }
      return {
        ok: true,
        installed: device === 'dev-laptop' && (mode === 'computer' || mode === 'computer-ready'),
        version: '0.62.1',
        pinned: true,
        accessibility: 'granted',
        screenRecording: granted ? 'granted' : 'denied',
        reason: null,
      }
    },
    grant: async () => {
      granted = true
      return { ok: true, text: 'permissions guide started' }
    },
    oldMain: async (action) =>
      mode === 'moved-far'
        ? { state: 'manual', command: `classify primary ${action}` }
        : { state: 'done' },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function fakeDevicesMode(query: URLSearchParams): FakeDevicesMode | null {
  const wanted = query.get('fakeDevices')
  return wanted === 'ready' ||
    wanted === 'blocked' ||
    wanted === 'moving' ||
    wanted === 'reconnect-failed' ||
    wanted === 'moved' ||
    wanted === 'moved-far' ||
    wanted === 'computer' ||
    wanted === 'computer-ready' ||
    wanted === 'merged' ||
    wanted === 'stale' ||
    wanted === 'app-only' ||
    wanted === 'cua-warning' ||
    wanted === 'unmerged' ||
    wanted === 'pair-key'
    ? wanted
    : null
}
