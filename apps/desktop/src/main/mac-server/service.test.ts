import { cp, mkdir, mkdtemp, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CloudflareAccess, SettingsFile } from '../connection/config'
import type { ClassifyServerReach } from '../../shared/connection'
import type { MacServerStatus } from '../../shared/mac-server'
import type { JoinRecordView } from '../server/this-mac'
import type { MacServerHost, ServerHealth } from './install'
import {
  createMacServerManager,
  joinStateOf,
  MAIN_REFUSAL,
  REJOIN_OFFLINE,
  WAIT_RECHECK_MS,
  type MacServerLink,
} from './service'

const B = '0.4.0'
const BIN = ['apps', 'server', 'dist', 'cli', 'bin.js'] as const
const LOOPBACK: ClassifyServerReach = { kind: 'address', url: 'ws://127.0.0.1:8787' }
const OTHER: ClassifyServerReach = { kind: 'ssh', host: 'test-box', port: 8787 }
const REMOTE_URL = 'wss://classify.example.com'
const REMOTE: ClassifyServerReach = { kind: 'address', url: REMOTE_URL }

let root: string
let dir: string
let dataDir: string
let bundle: string

async function tree(path: string, cli: string): Promise<void> {
  await mkdir(join(path, ...BIN.slice(0, -1)), { recursive: true })
  await writeFile(join(path, ...BIN), cli)
}

function memoryFile(text: string | null = null): SettingsFile {
  let value = text
  return {
    read: () => value,
    write: (next) => {
      value = next
    },
  }
}

type World = {
  reach: ClassifyServerReach | null
  connected: boolean
  health: ServerHealth | null
  join: JoinRecordView | null
  unsigned: boolean
  access: CloudflareAccess | undefined
  calls: string[][]
  hostRuns: { call: string[]; env: NodeJS.ProcessEnv | undefined }[]
  timers: { run: () => void; ms: number }[]
}

function setup(patch: Partial<World> = {}, prefs = memoryFile()) {
  const world: World = {
    reach: null,
    connected: false,
    health: { version: B, workers: 0 },
    join: null,
    unsigned: false,
    access: undefined,
    calls: [],
    hostRuns: [],
    timers: [],
    ...patch,
  }
  const linkListeners = new Set<() => void>()
  const host: MacServerHost = {
    dir,
    dataDir,
    env: {},
    bundle,
    bundledNode: '/Applications/Maru.app/node',
    installedNode: '/Users/test/helper/node',
    copyTree: (from, to) => cp(from, to, { recursive: true }),
    run: async (command, args, env) => {
      const call = [command, ...args]
      world.calls.push(call)
      world.hostRuns.push({ call, env })
      if (args[0] === 'join') {
        world.join = { device: 'dev-new', primary: args[1] ?? '', reach: null, keyMatches: true }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
    verifyBundle: async () => (world.unsigned ? 'This build of Classify is not signed.' : null),
    agentLoaded: async () => true,
    restart: async () => {
      world.calls.push(['kickstart'])
      return { code: 0, stdout: '', stderr: '' }
    },
    stopAgent: async () => {
      world.calls.push(['bootout'])
    },
    health: async () => world.health,
    sleep: async () => undefined,
    now: () => 0,
  }
  const link: MacServerLink = {
    reach: () => world.reach,
    connected: () => world.connected,
    onChange: (listener) => {
      linkListeners.add(listener)
      return () => linkListeners.delete(listener)
    },
    addJoined: async (name) => {
      world.calls.push(['device.add', name])
      return 'JOIN-456'
    },
    pairAt: async (reach, code) => {
      world.calls.push(['pairAt', JSON.stringify(reach), code])
      world.reach = reach
      world.connected = true
      for (const listener of linkListeners) listener()
      return { ok: true, view: { reach, status: { kind: 'connected' } } }
    },
    stopDaemon: async () => {
      world.calls.push(['machine.daemon.stop'])
    },
    revoke: async (device) => {
      world.calls.push(['device.revoke', device])
    },
  }
  const manager = createMacServerManager({
    supported: true,
    host,
    prefs,
    link,
    cli: {
      link: join(root, 'bin', 'classify'),
      launcher: join(dir, 'bin', 'maru'),
      home: root,
      shell: '/bin/zsh',
      commandV: async () => join(root, 'bin', 'classify'),
    },
    role: {
      port: 8787,
      deviceName: 'Maru (desktop)',
      exec: async () => ({ ok: true, stdout: 'code: PAIR-123\n' }),
      computerName: async () => 'Test Mac',
      sleep: async () => undefined,
    },
    cloudflareAccess: async () => world.access,
    joinRecord: async () => world.join,
    setTimer: (run, ms) => {
      const timer = { run, ms }
      world.timers.push(timer)
      return () => {
        world.timers = world.timers.filter((entry) => entry !== timer)
      }
    },
  })
  const statuses: MacServerStatus[] = []
  manager.onChange((view) => {
    const last = statuses.at(-1)
    if (JSON.stringify(last) !== JSON.stringify(view.status)) statuses.push(view.status)
  })
  const changeLink = (next: Partial<Pick<World, 'reach' | 'connected'>>) => {
    Object.assign(world, next)
    for (const listener of linkListeners) listener()
  }
  return { manager, world, statuses, changeLink, prefs }
}

async function installedByApp(version: string): Promise<void> {
  await tree(join(dir, 'app'), 'installed')
  await writeFile(join(dir, 'version'), `release v${version}\n`)
  await writeFile(join(dir, 'installed-by'), 'app\n')
  await mkdir(join(dir, 'bin'), { recursive: true })
  await writeFile(join(dir, 'bin', 'maru'), '#!/bin/sh\n# maru-server-launcher\n')
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const ready = (manager: { view(): { status: MacServerStatus } }) => () =>
  manager.view().status.kind === 'ready'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mac-manager-'))
  dir = join(root, 'classify-server')
  dataDir = join(root, '.maru')
  bundle = join(root, 'Resources', 'server')
  await tree(join(bundle, 'app'), 'bundled')
  await writeFile(join(bundle, 'version'), `release v${B}\n`)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('createMacServerManager', () => {
  it('copies, starts, and connects a new Mac, then links the classify command', async () => {
    const { manager, statuses, world } = setup()
    await manager.run()
    expect(statuses).toEqual([
      { kind: 'working', step: 'copy', version: B },
      { kind: 'working', step: 'start', version: B },
      { kind: 'working', step: 'connect', version: B },
      { kind: 'ready', version: B, role: 'main', newer: false },
    ])
    expect(world.calls).toContainEqual(['pairAt', JSON.stringify(LOOPBACK), 'PAIR-123'])
    expect(await readlink(join(root, 'bin', 'classify'))).toBe(join(dir, 'bin', 'maru'))
    expect(await readlink(join(root, 'bin', 'maru'))).toBe(join(dir, 'bin', 'maru'))
    expect(manager.view().cli).toEqual({ kind: 'linked', path: join(root, 'bin', 'classify') })
    expect(manager.ownsServer()).toBe(true)
  })

  it('does nothing for an app install at the bundled version paired to this Mac', async () => {
    await installedByApp(B)
    const { manager, statuses, world } = setup({ reach: LOOPBACK, connected: true })
    await manager.run()
    expect(statuses).toEqual([{ kind: 'ready', version: B, role: 'main', newer: false }])
    expect(world.calls).toEqual([])
  })

  it('waits for Workers before a swap and checks again in 5 minutes', async () => {
    await installedByApp('0.3.9')
    const { manager, world } = setup({
      reach: LOOPBACK,
      connected: true,
      health: { version: '0.3.9', workers: 2 },
    })
    await manager.run()
    expect(manager.view().status).toEqual({ kind: 'waiting', version: B, workers: 2 })
    expect(world.timers.map((timer) => timer.ms)).toEqual([WAIT_RECHECK_MS])
    world.health = { version: B, workers: 0 }
    world.timers[0]?.run()
    await until(ready(manager))
    expect(manager.view().status).toEqual({ kind: 'ready', version: B, role: 'main', newer: false })
    expect(world.calls).toContainEqual(['kickstart'])
  })

  it('answers the update button with the Workers it waits for', async () => {
    await installedByApp('0.3.9')
    const { manager } = setup({
      reach: LOOPBACK,
      connected: true,
      health: { version: '0.3.9', workers: 1 },
    })
    expect(await manager.update()).toEqual({
      ok: false,
      message: 'Classify Server on this Mac waits for 1 Worker to finish.',
    })
  })

  it('reports a newer Beta server and leaves it', async () => {
    await installedByApp('0.4.1-beta.1')
    const { manager, world } = setup({ reach: LOOPBACK, connected: true })
    await manager.run()
    expect(manager.view().status).toEqual({
      kind: 'ready',
      version: '0.4.1-beta.1',
      role: 'main',
      newer: true,
    })
    expect(world.calls).toEqual([])
  })

  it('keeps the reason of a failed step and runs again on Try again', async () => {
    const { manager, world } = setup({ unsigned: true })
    await manager.run()
    expect(manager.view().status).toEqual({
      kind: 'failed',
      step: 'copy',
      reason: 'This build of Classify is not signed.',
    })
    world.unsigned = false
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'main' })
  })

  it('joins this Mac to the main device the app is paired with', async () => {
    await installedByApp(B)
    const { manager, world } = setup({ reach: OTHER, connected: true })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(world.calls).toEqual([
      ['device.add', 'Test Mac'],
      ['bootout'],
      [join(dir, 'bin', 'maru'), 'join', 'ssh:test-box:8787', '--code', 'JOIN-456'],
      [
        '/Applications/Maru.app/node',
        join(dir, 'app', 'apps', 'server', 'dist', 'cli', 'bin.js'),
        'service',
        'install',
      ],
    ])
    expect(manager.ownsServer()).toBe(false)
  })

  it('keeps a Mac that joined the ssh primary joined across an update, with no second pairing', async () => {
    await installedByApp('0.3.0')
    const joined: JoinRecordView = {
      device: 'dev-mac',
      primary: 'ssh:test-box:8787',
      reach: null,
      keyMatches: true,
    }
    const { manager, world } = setup({ reach: OTHER, connected: true, join: joined })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(world.calls.some((call) => call[0] === 'device.add' || call[1] === 'join')).toBe(false)
  })

  it('offers Join again when device.key does not match join.json, and joins again on request', async () => {
    await installedByApp(B)
    const broken: JoinRecordView = {
      device: 'dev-mac',
      primary: 'ssh:test-box:8787',
      reach: null,
      keyMatches: false,
    }
    const { manager, world } = setup({ reach: OTHER, connected: true, join: broken })
    await manager.run()
    expect(manager.view().status).toEqual({ kind: 'mismatch' })
    expect(world.calls).toEqual([])

    expect(await manager.rejoin()).toEqual({ ok: true })
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(world.calls.slice(0, 4)).toEqual([
      ['device.revoke', 'dev-mac'],
      ['device.add', 'Test Mac'],
      ['bootout'],
      [join(dir, 'bin', 'maru'), 'join', 'ssh:test-box:8787', '--code', 'JOIN-456'],
    ])
  })

  it('does not join again while the app is not connected to the main device', async () => {
    await installedByApp(B)
    const broken: JoinRecordView = {
      device: 'dev-mac',
      primary: 'ssh:test-box:8787',
      reach: null,
      keyMatches: false,
    }
    const { manager, world } = setup({ reach: OTHER, connected: false, join: broken })
    await manager.run()
    expect(await manager.rejoin()).toEqual({ ok: false, error: REJOIN_OFFLINE })
    expect(manager.view().status).toEqual({ kind: 'mismatch' })
    expect(world.calls).toEqual([])
  })

  it('joins once the app connects to its primary', async () => {
    await installedByApp(B)
    const { manager, world, changeLink } = setup({ reach: OTHER, connected: false })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'alone' })
    changeLink({ connected: true })
    await until(() => manager.view().status.kind === 'ready' && world.calls.length > 2)
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(world.calls[0]).toEqual(['device.add', 'Test Mac'])
  })

  it('joins after Get started pairs the app with another computer', async () => {
    const { manager, changeLink } = setup()
    await manager.run()
    expect(manager.view().status).toMatchObject({ role: 'main' })
    changeLink({ reach: OTHER, connected: true })
    await until(() => JSON.stringify(manager.view().status).includes('joined'))
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
  })

  it('refuses the off switch while this Mac is the main device', async () => {
    await installedByApp(B)
    const { manager, world } = setup({ reach: LOOPBACK, connected: true })
    expect(await manager.setRun(false)).toEqual({ ok: false, error: MAIN_REFUSAL })
    expect(manager.view().run).toBe(true)
    expect(world.calls).toEqual([])
  })

  it('stops the daemon on the primary, then the LaunchAgent, and stays off', async () => {
    await installedByApp(B)
    const { manager, world } = setup({ reach: OTHER, connected: true, join: null })
    expect(await manager.setRun(false)).toEqual({ ok: true })
    expect(world.calls).toEqual([['machine.daemon.stop'], ['bootout']])
    expect(manager.view()).toMatchObject({ run: false, status: { kind: 'off' } })
    await manager.run()
    expect(manager.view().status).toEqual({ kind: 'off' })
    world.calls.length = 0
    await manager.setRun(true)
    await until(ready(manager))
    expect(manager.view()).toMatchObject({ run: true, status: { kind: 'ready', role: 'joined' } })
  })

  it('reads the off switch from the saved prefs', async () => {
    const { manager } = setup({}, memoryFile('{"run":false}'))
    expect(manager.view().status).toEqual({ kind: 'off' })
    await manager.run()
    expect(manager.view().status).toEqual({ kind: 'off' })
  })

  it('puts a crashed swap back before it plans', async () => {
    await installedByApp('0.3.9')
    await tree(join(dir, 'app.next'), 'half')
    const { manager } = setup({ reach: LOOPBACK, connected: true })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', version: B })
  })

  it('names this Mac’s daemon from join.json only for an app install', async () => {
    await installedByApp(B)
    const join = { device: 'dev-mac', primary: 'ssh:test-box:8787', reach: OTHER, keyMatches: true }
    const { manager } = setup({ reach: OTHER, connected: true, join })
    await manager.run()
    expect(await manager.ownDaemon()).toBe('dev-mac')
  })

  it('passes Cloudflare Access credentials to join in its environment and writes the 0600 file without them in arguments', async () => {
    await installedByApp(B)
    const access = { clientId: 'cf-id.access', clientSecret: 'synthetic-access-secret' }
    const { manager, world } = setup({ reach: REMOTE, connected: true, access })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    const file = join(dataDir, 'cloudflare-access.json')
    expect(await readFile(file, 'utf8')).toBe(
      `${JSON.stringify({ clientId: access.clientId, clientSecret: access.clientSecret }, null, 2)}\n`,
    )
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(dataDir)).mode & 0o777).toBe(0o700)
    expect(JSON.stringify(world.calls)).not.toContain(access.clientSecret)
    const joinRun = world.hostRuns.find((run) => run.call[1] === 'join')
    expect(joinRun?.env).toEqual({
      CLASSIFY_CF_ACCESS_CLIENT_ID: access.clientId,
      CLASSIFY_CF_ACCESS_CLIENT_SECRET: access.clientSecret,
    })
    const install = world.hostRuns.find((run) => run.call.includes('service'))
    expect(install?.env).toEqual({})
    expect(world.calls.some((call) => call[0] === 'kickstart')).toBe(false)
  })

  it('writes, rotates, and clears the joined server credential file and restarts the LaunchAgent', async () => {
    await installedByApp(B)
    const joined: JoinRecordView = {
      device: 'dev-mac',
      primary: REMOTE_URL,
      reach: null,
      keyMatches: true,
    }
    const first = { clientId: 'cf-id.access', clientSecret: 'first-secret' }
    const rotated = { clientId: 'cf-id-2.access', clientSecret: 'second-secret' }
    const { manager, world } = setup({
      reach: REMOTE,
      connected: true,
      join: joined,
      access: first,
    })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    const file = join(dataDir, 'cloudflare-access.json')
    expect(await readFile(file, 'utf8')).toBe(
      `${JSON.stringify({ clientId: first.clientId, clientSecret: first.clientSecret }, null, 2)}\n`,
    )
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(world.calls).toEqual([['kickstart']])

    world.access = rotated
    await manager.run()
    expect(await readFile(file, 'utf8')).toBe(
      `${JSON.stringify({ clientId: rotated.clientId, clientSecret: rotated.clientSecret }, null, 2)}\n`,
    )
    expect(world.calls).toEqual([['kickstart'], ['kickstart']])

    world.access = undefined
    await manager.run()
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
    expect(world.calls).toEqual([['kickstart'], ['kickstart'], ['kickstart']])

    await manager.run()
    expect(world.calls).toHaveLength(3)
  })

  it('deletes stale joined server credentials when none are configured and restarts the LaunchAgent', async () => {
    await installedByApp(B)
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    const file = join(dataDir, 'cloudflare-access.json')
    await writeFile(
      file,
      `${JSON.stringify({ clientId: 'old-id.access', clientSecret: 'old-secret' }, null, 2)}\n`,
      { mode: 0o600 },
    )
    const joined: JoinRecordView = {
      device: 'dev-mac',
      primary: REMOTE_URL,
      reach: null,
      keyMatches: true,
    }
    const { manager, world } = setup({ reach: REMOTE, connected: true, join: joined })
    await manager.run()
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
    expect(world.calls).toEqual([['kickstart']])
  })

  it('treats partial Cloudflare Access credentials as unset and removes the file', async () => {
    await installedByApp(B)
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    const file = join(dataDir, 'cloudflare-access.json')
    await writeFile(
      file,
      `${JSON.stringify({ clientId: 'old-id.access', clientSecret: 'old-secret' }, null, 2)}\n`,
      { mode: 0o600 },
    )
    const joined: JoinRecordView = {
      device: 'dev-mac',
      primary: REMOTE_URL,
      reach: null,
      keyMatches: true,
    }
    const { manager, world } = setup({
      reach: REMOTE,
      connected: true,
      join: joined,
      access: { clientId: 'only-id.access', clientSecret: '' },
    })
    await manager.run()
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
    expect(world.calls).toEqual([['kickstart']])
  })

  it('restarts the joined server when the primary reach changes with the same credentials file', async () => {
    await installedByApp(B)
    const joined: JoinRecordView = {
      device: 'dev-mac',
      primary: REMOTE_URL,
      reach: null,
      keyMatches: true,
    }
    const access = { clientId: 'cf-id.access', clientSecret: 'synthetic-access-secret' }
    const { manager, world, changeLink } = setup({
      reach: REMOTE,
      connected: true,
      join: joined,
      access,
    })
    await manager.run()
    expect(world.calls).toEqual([['kickstart']])
    changeLink({ reach: { kind: 'address', url: `${REMOTE_URL}/` } })
    await until(() => world.calls.filter((call) => call[0] === 'kickstart').length === 2)
    expect(manager.view().status).toMatchObject({ kind: 'ready', role: 'joined' })
    expect(await readFile(join(dataDir, 'cloudflare-access.json'), 'utf8')).toBe(
      `${JSON.stringify({ clientId: access.clientId, clientSecret: access.clientSecret }, null, 2)}\n`,
    )
  })
})

describe('joinStateOf', () => {
  const record = (patch: Partial<JoinRecordView>): JoinRecordView => ({
    device: 'dev-mac',
    primary: 'ws://192.0.2.10:8787',
    reach: null,
    keyMatches: true,
    ...patch,
  })

  it.each<[JoinRecordView | null, ClassifyServerReach | null, string]>([
    [null, OTHER, 'none'],
    [record({ reach: OTHER }), OTHER, 'this-primary'],
    [record({ reach: { kind: 'ssh', host: 'other-box', port: 8787 } }), OTHER, 'other-primary'],
    [record({}), { kind: 'address', url: 'ws://192.0.2.10:8787/' }, 'this-primary'],
    [record({}), { kind: 'address', url: 'wss://classify.example.com' }, 'other-primary'],
    [record({}), null, 'other-primary'],
    [record({ primary: 'ssh:test-box:8787' }), OTHER, 'this-primary'],
    [record({ primary: 'ssh:test-box:8787', keyMatches: false }), OTHER, 'mismatch'],
    [record({ primary: 'ssh:test-box' }), OTHER, 'this-primary'],
    [record({ primary: 'ssh:other-box:8787' }), OTHER, 'other-primary'],
    [
      record({ primary: 'ssh:test-box:8787' }),
      { kind: 'address', url: 'ws://test-box:8787' },
      'other-primary',
    ],
    [
      record({ primary: 'classify://server-key-1' }),
      {
        kind: 'key',
        server: 'server-key-1',
        publicKey: 'test-public-key',
        relays: ['https://relay.example.com'],
      },
      'this-primary',
    ],
    [
      record({ primary: 'maru://server-key-1' }),
      {
        kind: 'key',
        server: 'server-key-1',
        publicKey: 'test-public-key',
        relays: ['https://relay.example.com'],
      },
      'this-primary',
    ],
    [
      record({ primary: 'classify://other-server' }),
      {
        kind: 'key',
        server: 'server-key-1',
        publicKey: 'test-public-key',
        relays: ['https://relay.example.com'],
      },
      'other-primary',
    ],
  ])('%j with %j is %s', (joined, reach, state) => {
    expect(joinStateOf(joined, reach)).toBe(state)
  })
})
