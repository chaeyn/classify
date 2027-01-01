import { describe, expect, it } from 'vitest'
import {
  canBecomeMain,
  canMachineBecomeMain,
  choiceLabel,
  deviceChoices,
  handoverOf,
  machineChoices,
  machineMoveDevice,
  machineRenameTarget,
  oldMainWay,
  parseDeviceAdd,
  parseDeviceRename,
  parseHandover,
  parseMoveInput,
  probeFailure,
  selfDeviceName,
  snapshotChoices,
  deviceHasOnlineApp,
  type ServerDevice,
  type ServerMachine,
  type ServerMachinePart,
} from './server-devices'

const device = (patch: Partial<ServerDevice>): ServerDevice => ({
  id: 'd',
  kind: 'ssh',
  name: 'Device',
  sshAlias: null,
  pairedAt: null,
  lastSeenAt: null,
  online: false,
  self: false,
  ...patch,
})

describe('main device', () => {
  it('offers the move on an ssh device and an online joined device only', () => {
    expect(canBecomeMain(device({ kind: 'ssh' }))).toBe(true)
    expect(canBecomeMain(device({ kind: 'joined', online: true }))).toBe(true)
    expect(canBecomeMain(device({ kind: 'joined', online: false }))).toBe(false)
    expect(canBecomeMain(device({ kind: 'client', online: true }))).toBe(false)
    expect(canBecomeMain(device({ kind: 'primary', online: true }))).toBe(false)
  })

  it('runs commands on this computer or the ssh host of the previous reach, and nowhere else', () => {
    expect(oldMainWay({ kind: 'address', url: 'ws://127.0.0.1:8787' })).toEqual({ kind: 'local' })
    expect(oldMainWay({ kind: 'ssh', host: 'test-box', port: 8787 })).toEqual({
      kind: 'ssh',
      host: 'test-box',
    })
    expect(oldMainWay({ kind: 'address', url: 'wss://classify.example.com' })).toEqual({
      kind: 'manual',
    })
    expect(oldMainWay(null)).toEqual({ kind: 'manual' })
  })

  it('keeps the copy seven days after the hand-over when the server does not say', () => {
    const source = { id: 'old', name: 'Laptop' }
    expect(
      handoverOf({ handedOverAt: '2026-01-02T00:00:00.000Z', keepUntil: null }, source, new Date()),
    ).toEqual({
      device: 'old',
      name: 'Laptop',
      at: '2026-01-02T00:00:00.000Z',
      keepUntil: '2026-01-09T00:00:00.000Z',
    })
    const kept = handoverOf(
      { handedOverAt: '2026-01-02T00:00:00.000Z', keepUntil: '2026-01-05T00:00:00.000Z' },
      source,
      new Date(),
    )
    expect(kept.keepUntil).toBe('2026-01-05T00:00:00.000Z')
    expect(parseHandover(kept)).toEqual(kept)
    expect(parseHandover({ device: 'old' })).toBeNull()
  })

  it('reads a move request only with a valid reach and an explicit secrets choice', () => {
    const reach = { kind: 'ssh', host: 'test-box', port: 8787 }
    expect(parseMoveInput({ target: 'd', reach, withoutSecrets: false })).toEqual({
      target: 'd',
      reach,
      withoutSecrets: false,
    })
    expect(parseMoveInput({ target: 'd', reach })).toBeNull()
    expect(
      parseMoveInput({
        target: 'd',
        reach: { kind: 'ssh', host: '-oX', port: 1 },
        withoutSecrets: true,
      }),
    ).toBeNull()
  })
})

describe('server devices', () => {
  it('accepts an ssh host and uses it as the name when none is given', () => {
    expect(parseDeviceAdd({ host: ' build-box ', name: '' })).toEqual({
      host: 'build-box',
      name: 'build-box',
    })
    expect(parseDeviceAdd({ host: 'me@build-box', name: 'Build' })).toEqual({
      host: 'me@build-box',
      name: 'Build',
    })
    expect(parseDeviceAdd({ host: '-oProxyCommand=x' })).toBeNull()
    expect(parseDeviceAdd({ host: 'a b' })).toBeNull()
  })

  it('refuses an empty rename', () => {
    expect(parseDeviceRename({ id: 'd', name: '  ' })).toBeNull()
    expect(parseDeviceRename({ id: 'd', name: ' GPU box ' })).toEqual({ id: 'd', name: 'GPU box' })
  })

  it('splits the probe failure class from the message', () => {
    expect(probeFailure('timeout: build-box did not answer')).toEqual({
      problem: 'timeout',
      error: 'build-box did not answer',
    })
    expect(probeFailure('primary unreachable')).toEqual({
      problem: null,
      error: 'primary unreachable',
    })
  })

  it('derives main-move eligibility and rename target from a machine', () => {
    const machine = (patch: Partial<ServerMachine>): ServerMachine => ({
      id: 'm',
      name: 'mac',
      merged: false,
      state: 'online',
      version: null,
      self: false,
      app: null,
      daemon: null,
      ...patch,
    })
    const joined = machine({
      merged: true,
      app: {
        id: 'a',
        kind: 'client',
        lastSeenAt: null,
        state: 'online',
        version: null,
        sshAlias: null,
      },
      daemon: {
        id: 'd',
        kind: 'joined',
        lastSeenAt: null,
        state: 'online',
        version: null,
        sshAlias: null,
      },
    })
    const offlineJoined = machine({
      daemon: {
        id: 'd',
        kind: 'joined',
        lastSeenAt: null,
        state: 'offline',
        version: null,
        sshAlias: null,
      },
    })
    const appOnly = machine({
      app: {
        id: 'a',
        kind: 'client',
        lastSeenAt: null,
        state: 'online',
        version: null,
        sshAlias: null,
      },
    })
    const ssh = machine({
      daemon: {
        id: 's',
        kind: 'ssh',
        lastSeenAt: null,
        state: null,
        version: null,
        sshAlias: 'gpu',
      },
    })
    expect(canMachineBecomeMain(joined)).toBe(true)
    expect(canMachineBecomeMain(offlineJoined)).toBe(false)
    expect(canMachineBecomeMain(appOnly)).toBe(false)
    expect(canMachineBecomeMain(ssh)).toBe(true)
    expect(machineRenameTarget(joined)).toBe('d')
    expect(machineRenameTarget(appOnly)).toBe('a')
    expect(machineMoveDevice(ssh)).toMatchObject({ id: 's', kind: 'ssh', sshAlias: 'gpu' })
    expect(machineMoveDevice(appOnly)).toBeNull()
  })
})

describe('device choices', () => {
  const part = (id: string, kind: ServerMachinePart['kind']): ServerMachinePart => ({
    id,
    kind,
    lastSeenAt: null,
    state: 'online',
    version: null,
    sshAlias: null,
  })
  const machine = (patch: Partial<ServerMachine>): ServerMachine => ({
    id: 'm',
    name: 'Machine',
    merged: false,
    state: 'online',
    version: null,
    self: false,
    app: null,
    daemon: null,
    ...patch,
  })

  it('offers one choice per machine with a daemon, by the daemon id and the machine name', () => {
    const choices = machineChoices([
      machine({
        id: 'mac',
        name: 'Studio',
        merged: true,
        self: true,
        app: part('app-studio', 'client'),
        daemon: part('daemon-studio', 'joined'),
      }),
      machine({ id: 'phone', name: 'Phone', app: part('app-phone', 'client') }),
      machine({ id: 'gpu', name: 'GPU box', daemon: part('ssh-gpu', 'ssh') }),
      machine({ id: 'home', name: 'Home server', daemon: part('primary', 'primary') }),
    ])
    expect(choices).toEqual([
      { id: 'primary', name: 'Home server', kind: 'primary', self: false },
      { id: 'daemon-studio', name: 'Studio', kind: 'joined', self: true },
      { id: 'ssh-gpu', name: 'GPU box', kind: 'ssh', self: false },
    ])
  })

  it('falls back to device rows without client or revoked rows', () => {
    const choices = deviceChoices([
      { id: 'app', kind: 'client', name: 'Laptop' },
      { id: 'mini', kind: 'joined', name: 'Mini' },
      { id: 'old', kind: 'ssh', name: 'Old box', revoked: true },
      { id: 'primary', kind: 'primary', name: 'Home server' },
    ])
    expect(choices).toEqual([
      { id: 'primary', name: 'Home server', kind: 'primary', self: false },
      { id: 'mini', name: 'Mini', kind: 'joined', self: false },
    ])
  })

  it('reads machines from a snapshot, device rows when it has none, and nothing while loading', () => {
    const main = { reach: null, previous: null, handover: null, move: null }
    const devices: ServerDevice[] = [
      device({ id: 'primary', kind: 'primary', name: 'Home server' }),
      device({ id: 'app', kind: 'client', name: 'Laptop', self: true }),
    ]
    const machines = [
      machine({ id: 'home', name: 'Home server', daemon: part('primary', 'primary') }),
      machine({ id: 'mac', name: 'Laptop', self: true, app: part('app', 'client') }),
    ]
    const home = { id: 'primary', name: 'Home server', kind: 'primary', self: false }
    expect(snapshotChoices({ state: 'ready', devices, machines, main })).toEqual([home])
    expect(snapshotChoices({ state: 'offline', devices, machines: null, main })).toEqual([home])
    expect(snapshotChoices({ state: 'loading' })).toEqual([])
  })

  it('names this computer from its machine, then its device row, and not before the list loads', () => {
    const main = { reach: null, previous: null, handover: null, move: null }
    const devices: ServerDevice[] = [
      device({ id: 'primary', kind: 'primary', name: 'Home server' }),
      device({ id: 'app', kind: 'client', name: 'test-box', self: true }),
    ]
    const machines = [
      machine({ id: 'home', name: 'Home server', daemon: part('primary', 'primary') }),
      machine({ id: 'mac', name: 'Studio', self: true, app: part('app', 'client') }),
    ]
    expect(selfDeviceName({ state: 'ready', devices, machines, main })).toBe('Studio')
    expect(selfDeviceName({ state: 'offline', devices, machines: null, main })).toBe('test-box')
    expect(selfDeviceName({ state: 'offline', devices: null, main })).toBeNull()
    expect(
      selfDeviceName({ state: 'ready', devices: [device({ name: '  ', self: true })], main }),
    ).toBeNull()
    expect(
      selfDeviceName({ state: 'ready', devices: [device({ name: 'Other' })], main }),
    ).toBeNull()
    expect(selfDeviceName({ state: 'loading' })).toBeNull()
    expect(selfDeviceName({ state: 'off' })).toBeNull()
  })

  it('labels the machine of this app This Mac on macOS and This computer elsewhere', () => {
    const mine = { id: 'd', name: 'Studio', kind: 'joined' as const, self: true }
    const other = { ...mine, self: false }
    expect(choiceLabel(mine, 'darwin')).toBe('This Mac')
    expect(choiceLabel(mine, 'linux')).toBe('This computer')
    expect(choiceLabel(other, 'darwin')).toBe('Studio')
  })
})

describe('device terminal host', () => {
  const part = (
    id: string,
    kind: ServerMachinePart['kind'],
    state: ServerMachinePart['state'],
  ): ServerMachinePart => ({
    id,
    kind,
    lastSeenAt: null,
    state,
    version: null,
    sshAlias: null,
  })
  const snapshot = (machines: ServerMachine[] | null | undefined) => ({
    state: 'ready' as const,
    devices: [device({ id: 'dev-main', kind: 'primary' as const, name: 'Test Mac', online: true })],
    ...(machines === undefined ? {} : { machines }),
    main: { reach: null, previous: null, handover: null, move: null },
  })
  const machine = (app: ServerMachinePart | null): ServerMachine => ({
    id: 'm1',
    name: 'Test Mac',
    merged: app !== null,
    state: 'online',
    version: null,
    self: false,
    app,
    daemon: part('dev-main', 'primary', 'online'),
  })

  it('reports an online app only when the device machine has an online app part', () => {
    expect(
      deviceHasOnlineApp(snapshot([machine(part('dev-app', 'client', 'online'))]), 'dev-main'),
    ).toBe(true)
  })

  it('reports no online app when the app part is missing or offline', () => {
    expect(deviceHasOnlineApp(snapshot([machine(null)]), 'dev-main')).toBe(false)
    expect(
      deviceHasOnlineApp(snapshot([machine(part('dev-app', 'client', 'offline'))]), 'dev-main'),
    ).toBe(false)
    expect(deviceHasOnlineApp(snapshot([]), 'dev-main')).toBe(false)
  })

  it('does not guess when the server does not report machines or the device is unknown', () => {
    expect(deviceHasOnlineApp(snapshot(undefined), 'dev-main')).toBe(false)
    expect(deviceHasOnlineApp(snapshot(null), 'dev-main')).toBe(false)
    expect(deviceHasOnlineApp(snapshot([machine(null)]), 'dev-other')).toBe(false)
  })
})
