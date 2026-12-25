import type { Move, Result } from '@chaeyn/classify-protocol'
import { isLoopbackUrl, parseClassifyServerReach, type ClassifyServerReach } from './connection'
import { isSshHost } from './runs'
import { t, type MessageKey } from './i18n'

const SERVER_DEVICE_KINDS = ['primary', 'joined', 'client', 'ssh'] as const

export type ServerDeviceKind = (typeof SERVER_DEVICE_KINDS)[number]

export type ServerDeviceGpu = {
  name: string | null
  utilizationPct: number
  memoryTotalBytes: number
  memoryUsedBytes: number
}

type ServerDeviceStorage = {
  totalBytes: number
  freeBytes: number
}

export type ServerDeviceCapacity = {
  cores: number
  load: number
  totalMemory: number
  freeMemory: number
  workers: number
  reportedAt: string
  gpus?: readonly ServerDeviceGpu[]
  storage?: ServerDeviceStorage | null
}

export type ServerDevice = {
  id: string
  kind: ServerDeviceKind
  name: string
  sshAlias: string | null
  pairedAt: string | null
  lastSeenAt: string | null
  online: boolean
  self: boolean
  capacity?: ServerDeviceCapacity | null
}

type ServerMachineState = 'online' | 'offline'

export type ServerMachinePart = {
  id: string
  kind: ServerDeviceKind
  lastSeenAt: string | null
  state: ServerMachineState | null
  version: string | null
  sshAlias: string | null
  capacity?: ServerDeviceCapacity | null
}

export type ServerMachine = {
  id: string
  name: string
  merged: boolean
  state: ServerMachineState | null
  version: string | null
  self: boolean
  app: ServerMachinePart | null
  daemon: ServerMachinePart | null
}

export function canBecomeMain(device: ServerDevice): boolean {
  return device.kind === 'ssh' || (device.kind === 'joined' && device.online)
}

export function canMachineBecomeMain(machine: ServerMachine): boolean {
  const daemon = machine.daemon
  if (!daemon) return false
  return daemon.kind === 'ssh' || (daemon.kind === 'joined' && daemon.state === 'online')
}

export function machineRenameTarget(machine: ServerMachine): string | null {
  return machine.daemon?.id ?? machine.app?.id ?? null
}

export function machineMoveDevice(machine: ServerMachine): ServerDevice | null {
  const daemon = machine.daemon
  if (!daemon) return null
  return {
    id: daemon.id,
    kind: daemon.kind,
    name: machine.name,
    sshAlias: daemon.sshAlias,
    pairedAt: null,
    lastSeenAt: daemon.lastSeenAt,
    online: daemon.state === 'online',
    self: machine.self,
  }
}

export type MainDeviceHandover = { device: string; name: string; at: string; keepUntil: string }

export type MainDeviceView = {
  reach: ClassifyServerReach | null
  previous: ClassifyServerReach | null
  handover: MainDeviceHandover | null
  move: Move | null
}

export type ServerDevicesSnapshot =
  | { state: 'off' }
  | { state: 'loading' }
  | {
      state: 'offline'
      devices: readonly ServerDevice[] | null
      machines?: readonly ServerMachine[] | null
      main: MainDeviceView
    }
  | {
      state: 'ready'
      devices: readonly ServerDevice[]
      machines?: readonly ServerMachine[] | null
      main: MainDeviceView
    }
  | { state: 'failed'; error: string }

export type MainDeviceCheck = Result<'primary.check'>

export type MainDeviceCheckInput = { target: string; reach: ClassifyServerReach }

export type MainDeviceMoveInput = MainDeviceCheckInput & { withoutSecrets: boolean }

export type MainDeviceTally = {
  bots: readonly { id: string; name: string }[]
  conversations: number
  routines: number
  skills: number
}

export type MainDeviceOutcome<T extends object = object> =
  ({ ok: true } & T) | { ok: false; error: string }

export type OldMainResult =
  | { state: 'done' }
  | { state: 'manual'; command: string }
  | { state: 'failed'; error: string; command: string | null }

export type OldMainWay = { kind: 'local' } | { kind: 'ssh'; host: string } | { kind: 'manual' }

export function oldMainWay(previous: ClassifyServerReach | null): OldMainWay {
  if (previous?.kind === 'ssh') return { kind: 'ssh', host: previous.host }
  if (previous?.kind === 'address' && isLoopbackUrl(previous.url)) return { kind: 'local' }
  return { kind: 'manual' }
}

export const OLD_MAIN_COMMANDS = {
  back: 'classify primary back',
  forget: 'classify primary forget',
} as const

export type OldMainAction = keyof typeof OLD_MAIN_COMMANDS

const KEEP_DAYS = 7

export function handoverOf(
  move: Pick<Move, 'handedOverAt' | 'keepUntil'> | null,
  source: { id: string; name: string },
  now: Date,
): MainDeviceHandover {
  const at = move?.handedOverAt ?? now.toISOString()
  const keepUntil =
    move?.keepUntil ?? new Date(Date.parse(at) + KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString()
  return { device: source.id, name: source.name, at, keepUntil }
}

export function parseHandover(raw: unknown): MainDeviceHandover | null {
  const value = record(raw)
  if (!value) return null
  const { device, name, at, keepUntil } = value
  return typeof device === 'string' &&
    typeof name === 'string' &&
    typeof at === 'string' &&
    typeof keepUntil === 'string'
    ? { device, name, at, keepUntil }
    : null
}

const SSH_PROBE_PROBLEMS = [
  'no-ssh',
  'unknown-host',
  'host-key-unknown',
  'host-key-changed',
  'no-key',
  'unreachable',
  'timeout',
  'other',
] as const

export type SshProbeProblem = (typeof SSH_PROBE_PROBLEMS)[number]

export type ServerDeviceAdd = { name: string; host: string }

export type ServerDeviceRename = { id: string; name: string }

export type ServerDeviceResult =
  { ok: true } | { ok: false; error: string; problem: SshProbeProblem | null }

export const PAIRING_NAME_MAX = 64

export type ServerDevicePairingInput = { name: string; address?: string }

export type ServerDevicePairingKind = 'address' | 'key'

type ServerDevicePairingFailure =
  'not-connected' | 'invalid-name' | 'invalid-address' | 'no-relay' | 'failed'

export type ServerDevicePairingResult =
  | { ok: true; kind: ServerDevicePairingKind; expiresAt: string; link: string }
  | { ok: false; reason: ServerDevicePairingFailure; error: string }

export const SERVER_DEVICES_CHANNELS = {
  snapshot: 'server-devices:snapshot',
  add: 'server-devices:add',
  rename: 'server-devices:rename',
  createPairing: 'server-devices:create-pairing',
  revoke: 'server-devices:revoke',
  revokeMachine: 'server-devices:revoke-machine',
  stopDaemon: 'server-devices:stop-daemon',
  refresh: 'server-devices:refresh',
  check: 'server-devices:check',
  move: 'server-devices:move',
  reconnect: 'server-devices:reconnect',
  tally: 'server-devices:tally',
  test: 'server-devices:test',
  oldMain: 'server-devices:old-main',
  computer: 'server-devices:computer',
  grant: 'server-devices:grant',
  changed: 'server-devices:changed',
} as const

export type ComputerPermission = 'granted' | 'denied' | 'not_required' | 'unknown'

export type DeviceComputer =
  | {
      ok: true
      installed: boolean
      version: string | null
      pinned: boolean
      accessibility: ComputerPermission
      screenRecording: ComputerPermission
      reason: string | null
    }
  | { ok: false; error: string; missing: boolean }

export type DeviceComputerGrant = { ok: boolean; text: string }

export function computerAllowed(state: ComputerPermission): boolean {
  return state === 'granted' || state === 'not_required'
}

export type ServerDevicesApi = {
  snapshot(): Promise<ServerDevicesSnapshot>
  add(input: ServerDeviceAdd): Promise<ServerDeviceResult>
  rename(input: ServerDeviceRename): Promise<ServerDeviceResult>
  createPairing(input: ServerDevicePairingInput): Promise<ServerDevicePairingResult>
  revoke(id: string): Promise<ServerDeviceResult>
  revokeMachine(id: string): Promise<ServerDeviceResult>
  stopDaemon(id: string): Promise<ServerDeviceResult>
  refresh(): Promise<MainDeviceOutcome>
  check(input: MainDeviceCheckInput): Promise<MainDeviceOutcome<{ check: MainDeviceCheck }>>
  move(input: MainDeviceMoveInput): Promise<MainDeviceOutcome<{ move: Move }>>
  reconnect(input: { move: string; reach: ClassifyServerReach }): Promise<MainDeviceOutcome>
  tally(): Promise<MainDeviceOutcome<{ tally: MainDeviceTally }>>
  test(bot: string): Promise<MainDeviceOutcome<{ reply: string }>>
  oldMain(action: OldMainAction): Promise<OldMainResult>
  computer(device: string): Promise<DeviceComputer>
  grant(device: string): Promise<DeviceComputerGrant>
  onChange(listener: (snapshot: ServerDevicesSnapshot) => void): () => void
}

export function deviceNameIn(snapshot: ServerDevicesSnapshot, id: string): string | null {
  if (snapshot.state !== 'ready' && snapshot.state !== 'offline') return null
  const machine = snapshot.machines?.find((item) => item.daemon?.id === id || item.app?.id === id)
  if (machine) return machine.name
  return snapshot.devices?.find((device) => device.id === id)?.name ?? null
}

type DeviceTerminalHost = 'app' | 'os'

export function deviceTerminalHost(
  snapshot: ServerDevicesSnapshot,
  id: string,
): DeviceTerminalHost | null {
  if (snapshot.state !== 'ready' && snapshot.state !== 'offline') return null
  const machines = snapshot.machines
  if (!machines) return null
  const machine = machines.find((item) => item.daemon?.id === id)
  if (machine) return machine.app?.state === 'online' ? 'app' : 'os'
  return snapshot.devices?.some((device) => device.id === id) ? 'os' : null
}

export const DEVICE_NAME_MAX = 200

export const DEVICE_KIND_LABEL: Record<ServerDeviceKind, MessageKey> = {
  primary: 'system.devices.kind.primary',
  joined: 'system.devices.kind.joined',
  client: 'system.devices.kind.client',
  ssh: 'system.devices.kind.ssh',
}

export type DeviceChoice = {
  readonly id: string
  readonly name: string
  readonly kind: Exclude<ServerDeviceKind, 'client'>
  readonly self: boolean
}

function primaryFirst(choices: DeviceChoice[]): DeviceChoice[] {
  return choices.sort((a, b) => Number(b.kind === 'primary') - Number(a.kind === 'primary'))
}

export function machineChoices(machines: readonly ServerMachine[]): DeviceChoice[] {
  return primaryFirst(
    machines.flatMap(({ name, self, daemon }): DeviceChoice[] =>
      daemon && daemon.kind !== 'client' ? [{ id: daemon.id, name, kind: daemon.kind, self }] : [],
    ),
  )
}

export function deviceChoices(
  devices: readonly { id: string; kind: ServerDeviceKind; name: string; revoked?: boolean }[],
): DeviceChoice[] {
  return primaryFirst(
    devices.flatMap(({ id, kind, name, revoked }): DeviceChoice[] =>
      kind === 'client' || revoked ? [] : [{ id, name, kind, self: false }],
    ),
  )
}

export function snapshotChoices(snapshot: ServerDevicesSnapshot): DeviceChoice[] {
  if (snapshot.state !== 'ready' && snapshot.state !== 'offline') return []
  return snapshot.machines
    ? machineChoices(snapshot.machines)
    : deviceChoices(snapshot.devices ?? [])
}

export function selfDeviceName(snapshot: ServerDevicesSnapshot): string | null {
  if (snapshot.state !== 'ready' && snapshot.state !== 'offline') return null
  const self =
    snapshot.machines?.find((machine) => machine.self) ??
    snapshot.devices?.find((device) => device.self)
  return self?.name.trim() || null
}

export function choiceLabel(choice: DeviceChoice, platform: string): string {
  if (!choice.self) return choice.name
  return t(platform === 'darwin' ? 'system.mac.title' : 'system.thisComputer')
}

export function probeFailure(message: string): { problem: SshProbeProblem | null; error: string } {
  const at = message.indexOf(': ')
  const head = at < 0 ? '' : message.slice(0, at)
  const problem = SSH_PROBE_PROBLEMS.find((candidate) => candidate === head) ?? null
  return problem ? { problem, error: message.slice(at + 2) } : { problem: null, error: message }
}

export function probeFixHint(problem: SshProbeProblem, host: string): string {
  switch (problem) {
    case 'no-key':
      return t('system.devices.hint.noKey')
    case 'host-key-unknown':
      return t('system.devices.hint.hostKeyUnknown', { host })
    case 'host-key-changed':
      return t('system.devices.hint.hostKeyChanged')
    case 'unknown-host':
      return t('system.devices.hint.unknownHost')
    case 'unreachable':
    case 'timeout':
      return t('system.devices.hint.unreachable')
    case 'no-ssh':
      return t('system.devices.hint.noSsh')
    case 'other':
      return t('system.devices.hint.other', { host })
  }
}

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function deviceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  return name === '' || name.length > DEVICE_NAME_MAX ? null : name
}

function deviceId(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' && raw.length <= 128 ? raw : null
}

export function parseDeviceAdd(raw: unknown): ServerDeviceAdd | null {
  const value = record(raw)
  if (!value || typeof value.host !== 'string') return null
  const host = value.host.trim()
  if (!isSshHost(host)) return null
  const name = value.name === undefined || value.name === '' ? host : deviceName(value.name)
  return name ? { name, host } : null
}

export function isPairingAddress(raw: string): boolean {
  const address = raw.trim()
  if (address === '' || address.length > 2048) return false
  if (!/^wss?:\/\//.test(address)) return false
  if (address.includes('#') || /\s/.test(address)) return false
  if (/^wss?:\/\/[^/?#]*@/.test(address)) return false
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return false
  }
  return (
    (url.protocol === 'ws:' || url.protocol === 'wss:') &&
    url.hostname !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.hash === ''
  )
}

export type PairingInputParse =
  | { ok: true; input: ServerDevicePairingInput }
  | { ok: false; reason: 'invalid-name' | 'invalid-address'; error: string }

export function parsePairingInput(raw: unknown): PairingInputParse {
  const value = record(raw)
  if (!value || typeof value.name !== 'string') {
    return {
      ok: false,
      reason: 'invalid-name',
      error: 'Enter a device name of 1 to 64 characters.',
    }
  }
  const name = value.name.trim()
  if (name === '' || name.length > PAIRING_NAME_MAX) {
    return {
      ok: false,
      reason: 'invalid-name',
      error: 'Enter a device name of 1 to 64 characters.',
    }
  }
  if (value.address !== undefined && value.address !== null && typeof value.address !== 'string') {
    return {
      ok: false,
      reason: 'invalid-address',
      error: 'Enter a ws:// or wss:// address with no user name or #fragment.',
    }
  }
  const address = typeof value.address === 'string' ? value.address.trim() : ''
  if (address !== '' && !isPairingAddress(address)) {
    return {
      ok: false,
      reason: 'invalid-address',
      error: 'Enter a ws:// or wss:// address with no user name or #fragment.',
    }
  }
  return { ok: true, input: address === '' ? { name } : { name, address } }
}

export function parseDeviceRename(raw: unknown): ServerDeviceRename | null {
  const value = record(raw)
  if (!value) return null
  const id = deviceId(value.id)
  const name = deviceName(value.name)
  return id && name ? { id, name } : null
}

export function parseDeviceId(raw: unknown): string | null {
  return deviceId(raw)
}

export function parseCheckInput(raw: unknown): MainDeviceCheckInput | null {
  const value = record(raw)
  const target = deviceId(value?.target)
  const reach = parseClassifyServerReach(value?.reach)
  return target && reach ? { target, reach } : null
}

export function parseMoveInput(raw: unknown): MainDeviceMoveInput | null {
  const input = parseCheckInput(raw)
  const withoutSecrets = record(raw)?.withoutSecrets
  return input && typeof withoutSecrets === 'boolean' ? { ...input, withoutSecrets } : null
}

export function parseReconnect(raw: unknown): { move: string; reach: ClassifyServerReach } | null {
  const value = record(raw)
  const move = deviceId(value?.move)
  const reach = parseClassifyServerReach(value?.reach)
  return move && reach ? { move, reach } : null
}

export function parseOldMainAction(raw: unknown): OldMainAction | null {
  return raw === 'back' || raw === 'forget' ? raw : null
}
