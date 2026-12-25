import { randomUUID } from 'node:crypto'
import type { ShellExec } from '@chaeyn/classify-runner'
import {
  FeatureMissingError,
  formatAddressPairingLink,
  formatPairingLink,
  type Device,
  type EventFrame,
  type Machine,
  type MachinePart,
  type Move,
} from '@chaeyn/classify-protocol'
import type { ClassifyServerReach } from '../../shared/connection'
import {
  handoverOf,
  oldMainWay,
  parsePairingInput,
  probeFailure,
  type MainDeviceCheck,
  type MainDeviceCheckInput,
  type MainDeviceMoveInput,
  type MainDeviceOutcome,
  type MainDeviceTally,
  type MainDeviceView,
  type OldMainAction,
  type OldMainResult,
  type OldMainWay,
  type DeviceComputer,
  type DeviceComputerGrant,
  type ServerDevice,
  type ServerDeviceCapacity,
  type ServerDeviceAdd,
  type ServerDevicePairingInput,
  type ServerDevicePairingResult,
  type ServerDeviceRename,
  type ServerDeviceResult,
  type ServerDevicesSnapshot,
  type ServerMachine,
  type ServerMachinePart,
} from '../../shared/server-devices'
import { ClassifyServerCallError } from './client'
import { readTally, runOldMain, sendTestMessage } from './primary'
import type { ClassifyServerService } from './service'
import type { ServerSettingsSource } from './settings'

export type ServerDevicesService = {
  snapshot(): ServerDevicesSnapshot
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
  stop(): void
}

type ServerDevicesServiceDeps = {
  source: ServerSettingsSource
  server: Pick<ClassifyServerService, 'stored' | 'move' | 'forgetHandover'>
  exec: (way: Exclude<OldMainWay, { kind: 'manual' }>) => ShellExec
  newId?: () => string
  now?: () => Date
  log?: (message: string) => void
  testPollMs?: number
  testWaitMs?: number
}

const TEST_POLL_MS = 1000
const TEST_WAIT_MS = 180_000

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failure(error: unknown): ServerDeviceResult {
  return { ok: false, error: errorText(error), problem: null }
}

type CapacityExtension = {
  readonly gpus?: readonly {
    readonly name?: unknown
    readonly utilizationPct?: unknown
    readonly memoryTotalBytes?: unknown
    readonly memoryUsedBytes?: unknown
  }[]
  readonly storage?: { readonly totalBytes?: unknown; readonly freeBytes?: unknown } | null
}

type DeviceCapacityLike = {
  readonly cores: number
  readonly load: number
  readonly totalMemory: number
  readonly freeMemory: number
  readonly workers: number
  readonly reportedAt: string
} & CapacityExtension

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toServerCapacity(capacity: DeviceCapacityLike | undefined): ServerDeviceCapacity | null {
  if (!capacity) return null
  const extension = capacity as DeviceCapacityLike
  const gpus = Array.isArray(extension.gpus)
    ? extension.gpus.flatMap((gpu) => {
        const utilizationPct = finiteNumber(gpu.utilizationPct)
        const memoryTotalBytes = finiteNumber(gpu.memoryTotalBytes)
        const memoryUsedBytes = finiteNumber(gpu.memoryUsedBytes)
        if (utilizationPct === null || memoryTotalBytes === null || memoryUsedBytes === null) {
          return []
        }
        return [
          {
            name: typeof gpu.name === 'string' ? gpu.name : null,
            utilizationPct,
            memoryTotalBytes,
            memoryUsedBytes,
          },
        ]
      })
    : undefined
  const storageTotal = finiteNumber(extension.storage?.totalBytes)
  const storageFree = finiteNumber(extension.storage?.freeBytes)
  return {
    cores: capacity.cores,
    load: capacity.load,
    totalMemory: capacity.totalMemory,
    freeMemory: capacity.freeMemory,
    workers: capacity.workers,
    reportedAt: capacity.reportedAt,
    ...(gpus !== undefined ? { gpus } : {}),
    ...(storageTotal !== null && storageFree !== null
      ? { storage: { totalBytes: storageTotal, freeBytes: storageFree } }
      : {}),
  }
}

function toMachinePart(part: MachinePart): ServerMachinePart {
  const capacity = (part as MachinePart & { capacity?: DeviceCapacityLike }).capacity
  return {
    id: part.id,
    kind: part.kind,
    lastSeenAt: part.lastSeenAt,
    state: part.state ?? null,
    version: part.version ?? null,
    sshAlias: part.sshAlias ?? null,
    capacity: toServerCapacity(capacity),
  }
}

export function toServerMachine(machine: Machine, self: string | null): ServerMachine {
  return {
    id: machine.id,
    name: machine.name,
    merged: machine.merged,
    state: machine.state ?? null,
    version: machine.version ?? null,
    self: self !== null && (machine.app?.id === self || machine.daemon?.id === self),
    app: machine.app ? toMachinePart(machine.app) : null,
    daemon: machine.daemon ? toMachinePart(machine.daemon) : null,
  }
}

export function createServerDevicesService(deps: ServerDevicesServiceDeps): ServerDevicesService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: ServerDevicesSnapshot) => void>()
  const rows = new Map<string, Device>()
  let machineRows: readonly Machine[] | null = null
  let machinesSupported = true
  let machineRefresh = 0
  let loaded = false
  let error: string | null = null
  let loading = false
  let generation = 0
  let connected = false
  let move: Move | null = null
  let moving: { id: string; source: { id: string; name: string } } | null = null
  const now = deps.now ?? (() => new Date())

  const main = (): MainDeviceView => {
    const stored = deps.server.stored()
    return {
      reach: stored?.reach ?? null,
      previous: stored?.previous ?? null,
      handover: stored?.handover ?? null,
      move,
    }
  }

  const view = (): ServerDevice[] => {
    const self = deps.server.stored()?.device ?? null
    return [...rows.values()]
      .filter((device) => !device.revoked)
      .map((device) => ({
        id: device.id,
        kind: device.kind,
        name: device.name,
        sshAlias: device.kind === 'ssh' ? device.sshAlias : null,
        pairedAt: device.pairedAt,
        lastSeenAt: device.lastSeenAt,
        online: device.state === 'online',
        self: device.id === self,
        capacity: toServerCapacity(device.capacity as DeviceCapacityLike | undefined),
      }))
      .sort((a, b) => Number(b.kind === 'primary') - Number(a.kind === 'primary'))
  }

  const machinesView = (): ServerMachine[] | null => {
    if (machineRows === null) return null
    const self = deps.server.stored()?.device ?? null
    return machineRows
      .map((machine) => toServerMachine(machine, self))
      .sort((a, b) => Number(b.daemon?.kind === 'primary') - Number(a.daemon?.kind === 'primary'))
  }

  const snapshot = (): ServerDevicesSnapshot => {
    if (source.url() === null) return { state: 'off' }
    if (!source.isConnected()) {
      return {
        state: 'offline',
        devices: loaded ? view() : null,
        machines: loaded ? machinesView() : null,
        main: main(),
      }
    }
    if (loaded) return { state: 'ready', devices: view(), machines: machinesView(), main: main() }
    if (error !== null && !loading) return { state: 'failed', error }
    return { state: 'loading' }
  }

  let last = JSON.stringify(snapshot())

  const emit = () => {
    const next = snapshot()
    const text = JSON.stringify(next)
    if (text === last) return
    last = text
    for (const listener of listeners) listener(next)
  }

  const upsert = (device: Device) => {
    rows.set(device.id, device)
    emit()
  }

  const refreshUnsupported = (failed: unknown): boolean =>
    failed instanceof FeatureMissingError ||
    (failed instanceof ClassifyServerCallError && failed.code === 'invalid_params')

  const fetchMachines = async (refresh = false): Promise<readonly Machine[] | null> => {
    try {
      const result = await source.call('machine.list', refresh ? { refresh: true } : {})
      machinesSupported = true
      return result.machines
    } catch (failed) {
      if (refresh && refreshUnsupported(failed)) return fetchMachines()
      if (failed instanceof FeatureMissingError) {
        machinesSupported = false
        return null
      }
      throw failed
    }
  }

  const refreshMachines = async () => {
    if (!machinesSupported || !source.isConnected()) return
    const run = generation
    const serial = ++machineRefresh
    try {
      const next = await fetchMachines()
      if (run !== generation || serial !== machineRefresh) return
      machineRows = next
      emit()
    } catch (failed) {
      if (run !== generation) return
      deps.log?.(`machine.list failed: ${errorText(failed)}`)
    }
  }

  const setRows = (devices: readonly Device[]) => {
    rows.clear()
    for (const device of devices) rows.set(device.id, device)
  }

  const reloadDevices = async () => {
    setRows((await source.call('device.list', {})).devices)
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    loading = true
    machinesSupported = true
    emit()
    try {
      const [result, status, machines] = await Promise.all([
        source.call('device.list', {}),
        source.call('primary.status', {}).catch(() => ({ move: null })),
        fetchMachines().catch((failed) => {
          deps.log?.(`machine.list failed: ${errorText(failed)}`)
          return null
        }),
      ])
      if (run !== generation) return
      setRows(result.devices)
      machineRows = machines
      move = status.move
      loaded = true
      loading = false
      error = null
      emit()
    } catch (failed) {
      if (run !== generation) return
      loading = false
      error = errorText(failed)
      deps.log?.(`device.list failed: ${error}`)
      emit()
    }
  }

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      rows.clear()
      machineRows = null
      machinesSupported = true
      loaded = false
      loading = false
      error = null
      connected = false
      move = null
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'device') {
      upsert(frame.data)
      if (loaded) void refreshMachines()
    } else if (frame.event === 'move') {
      move = frame.data
      emit()
    } else if (frame.event === 'reset' && source.isConnected()) void hydrate()
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  handleStatus()

  const offline = (): Extract<ServerDeviceResult, { ok: false }> | null =>
    source.isConnected()
      ? null
      : { ok: false, error: 'Classify Server is not connected.', problem: null }

  const issueClientCode = async (name: string) => {
    const issued = await source.call('device.add', { kind: 'client', name, key: newKey() })
    if (issued.kind !== 'client') {
      throw new Error('Classify Server did not issue a client pairing code.')
    }
    return issued
  }

  return {
    snapshot,
    async add(input) {
      const refused = offline()
      if (refused) return refused
      try {
        const result = await source.call('device.add', {
          kind: 'ssh',
          name: input.name.trim() || input.host,
          host: input.host,
          key: newKey(),
        })
        if (result.kind === 'ssh') {
          upsert(result.device)
          await refreshMachines()
        }
        return { ok: true }
      } catch (failed) {
        if (failed instanceof ClassifyServerCallError && failed.code === 'unavailable') {
          return { ok: false, ...probeFailure(failed.message) }
        }
        return failure(failed)
      }
    },
    async rename(input) {
      const refused = offline()
      if (refused) return refused
      try {
        upsert(await source.call('device.rename', { ...input, key: newKey() }))
        await refreshMachines()
        return { ok: true }
      } catch (failed) {
        return failure(failed)
      }
    },
    async createPairing(raw) {
      const parsed = parsePairingInput(raw)
      if (!parsed.ok) return parsed
      const { name, address } = parsed.input
      if (!source.isConnected()) {
        return {
          ok: false,
          reason: 'not-connected',
          error: 'Classify Server is not connected.',
        }
      }
      try {
        if (address !== undefined) {
          const issued = await issueClientCode(name)
          return {
            ok: true,
            kind: 'address',
            expiresAt: issued.expiresAt,
            link: formatAddressPairingLink(
              { address, code: issued.code, name },
              { scheme: 'classify' },
            ),
          }
        }
        const info = await source.call('connect.info', {})
        const relay = info.relays[0]
        if (relay === undefined) {
          return {
            ok: false,
            reason: 'no-relay',
            error: 'Classify Server has no Connect relay. Enter a server address for the phone.',
          }
        }
        const issued = await issueClientCode(name)
        return {
          ok: true,
          kind: 'key',
          expiresAt: issued.expiresAt,
          link: formatPairingLink(
            {
              server: info.server,
              publicKey: info.publicKey,
              relay,
              code: issued.code,
              name,
            },
            { scheme: 'classify' },
          ),
        }
      } catch (failed) {
        return { ok: false, reason: 'failed', error: errorText(failed) }
      }
    },
    async revoke(id) {
      const refused = offline()
      if (refused) return refused
      try {
        await source.call('device.revoke', { id, key: newKey() })
        const row = rows.get(id)
        if (row) upsert({ ...row, revoked: true })
        await refreshMachines()
        return { ok: true }
      } catch (failed) {
        return failure(failed)
      }
    },
    async revokeMachine(id) {
      const refused = offline()
      if (refused) return refused
      try {
        await source.call('machine.revoke', { id, key: newKey() })
        await refreshMachines()
        return { ok: true }
      } catch (failed) {
        return failure(failed)
      }
    },
    async stopDaemon(id) {
      const refused = offline()
      if (refused) return refused
      try {
        await source.call('machine.daemon.stop', { id, key: newKey() })
        await refreshMachines()
        return { ok: true }
      } catch (failed) {
        return failure(failed)
      }
    },
    async refresh() {
      const refused = offline()
      if (refused) return { ok: false, error: refused.error }
      const run = generation
      const serial = ++machineRefresh
      try {
        const next = await fetchMachines(true)
        if (run !== generation || serial !== machineRefresh) return { ok: true }
        machineRows = next
        if (next === null) {
          await reloadDevices()
          if (run !== generation || serial !== machineRefresh) return { ok: true }
        }
        emit()
        return { ok: true }
      } catch (failed) {
        return { ok: false, error: errorText(failed) }
      }
    },
    async check(input) {
      const refused = offline()
      if (refused) return { ok: false, error: refused.error }
      try {
        return { ok: true, check: await source.call('primary.check', input) }
      } catch (failed) {
        return { ok: false, error: errorText(failed) }
      }
    },
    async move(input) {
      const refused = offline()
      if (refused) return { ok: false, error: refused.error }
      const primary = [...rows.values()].find((row) => row.kind === 'primary' && !row.revoked)
      if (!primary) return { ok: false, error: 'Classify Server reported no main device.' }
      const id = newKey()
      moving = { id, source: { id: primary.id, name: primary.name } }
      try {
        const started = await source.call('primary.move', {
          id,
          target: input.target,
          reach: input.reach,
          ...(input.withoutSecrets ? { withoutSecrets: true } : {}),
        })
        move = started.move
        emit()
        return { ok: true, move: started.move }
      } catch (failed) {
        moving = null
        return { ok: false, error: errorText(failed) }
      }
    },
    async reconnect(input) {
      if (moving?.id !== input.move)
        return { ok: false, error: 'This app did not start that move.' }
      const handover = handoverOf(move?.id === input.move ? move : null, moving.source, now())
      const result = await deps.server.move(input.reach, handover)
      if (!result.ok) return result
      moving = null
      emit()
      return { ok: true }
    },
    tally: () => readTally(source),
    test: (bot) =>
      sendTestMessage(
        {
          source,
          newId: newKey,
          pollMs: deps.testPollMs ?? TEST_POLL_MS,
          waitMs: deps.testWaitMs ?? TEST_WAIT_MS,
        },
        bot,
      ),
    async computer(device) {
      const refused = offline()
      if (refused) return { ok: false, error: refused.error, missing: false }
      try {
        const status = await source.call('computer.status', { device })
        return {
          ok: true,
          installed: status.installed,
          version: status.version,
          pinned: status.pinned,
          accessibility: status.accessibility,
          screenRecording: status.screenRecording,
          reason: status.reason,
        }
      } catch (failed) {
        return {
          ok: false,
          error: errorText(failed),
          missing: failed instanceof FeatureMissingError,
        }
      }
    },
    async grant(device) {
      const refused = offline()
      if (refused) return { ok: false, text: refused.error }
      try {
        return await source.call('computer.grant', { device, key: newKey() })
      } catch (failed) {
        return { ok: false, text: errorText(failed) }
      }
    },
    async oldMain(action) {
      const stored = deps.server.stored()
      const way = oldMainWay(stored?.previous ?? null)
      const result = await runOldMain(way, action, deps.exec)
      if (result.state !== 'done' || !stored) return result
      if (action === 'forget') {
        deps.server.forgetHandover()
        emit()
        return result
      }
      if (!stored.previous) return result
      const back = await deps.server.move(stored.previous, null)
      return back.ok
        ? result
        : {
            state: 'failed',
            error: `Went back, but this app could not reconnect: ${back.error}`,
            command: null,
          }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      generation += 1
      offEvent()
      offStatus()
      listeners.clear()
    },
  }
}
