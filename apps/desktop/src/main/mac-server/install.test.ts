import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyServer,
  hasLeftover,
  HEALTH_WAIT_MS,
  LAUNCHER_MARK,
  readInstalled,
  recoverLeftover,
  startServer,
  swapServer,
  type MacServerHost,
  type RunResult,
  type ServerHealth,
} from './install'

const B = '0.4.0'
const BIN = ['apps', 'server', 'dist', 'cli', 'bin.js'] as const
const OK: RunResult = { code: 0, stdout: '', stderr: '' }
const INSTALLED_NODE = '/Users/test/Library/Application Support/Maru/Maru Server.app/node'

let root: string
let dir: string
let bundle: string

async function tree(path: string, cli: string): Promise<void> {
  await mkdir(join(path, ...BIN.slice(0, -1)), { recursive: true })
  await writeFile(join(path, ...BIN), cli)
}

const cliOf = (path: string) => readFile(join(path, ...BIN), 'utf8')
const text = (path: string) => readFile(path, 'utf8').catch(() => null)
const present = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

async function installScriptServer(version = 'release v0.3.9'): Promise<void> {
  await tree(join(dir, 'app'), 'old')
  await writeFile(join(dir, 'version'), `${version}\n`)
  await mkdir(join(dir, 'bin'), { recursive: true })
  await writeFile(join(dir, 'bin', 'maru'), '#!/bin/sh\n# homebrew launcher\n')
}

type FakeOptions = {
  unsigned?: boolean
  agent?: boolean
  env?: NodeJS.ProcessEnv
  run?: (command: string, args: readonly string[]) => RunResult
  health?: () => ServerHealth | null
}

function fakeHost(options: FakeOptions = {}) {
  const calls: string[][] = []
  const envs: (NodeJS.ProcessEnv | undefined)[] = []
  const env = options.env ?? {}
  let clock = 0
  const host: MacServerHost = {
    dir,
    dataDir: join(dir, 'data'),
    env,
    bundle,
    bundledNode: '/Applications/Maru.app/node',
    installedNode: INSTALLED_NODE,
    copyTree: (from, to) => cp(from, to, { recursive: true }),
    run: async (command, args, runEnv) => {
      calls.push([command, ...args])
      envs.push(runEnv)
      return options.run?.(command, args) ?? OK
    },
    verifyBundle: async () =>
      options.unsigned
        ? 'This build of Classify is not signed, so it does not install Classify Server.'
        : null,
    agentLoaded: async () => options.agent ?? true,
    restart: async () => {
      calls.push(['kickstart'])
      return OK
    },
    stopAgent: async () => {
      calls.push(['bootout'])
    },
    health: async () => (options.health ? options.health() : { version: B, workers: 0 }),
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
  }
  return { host, calls, envs, elapsed: () => clock }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mac-server-'))
  dir = join(root, 'classify-server')
  bundle = join(root, 'Maru.app', 'Contents', 'Resources', 'server')
  await tree(join(bundle, 'app'), 'new')
  await writeFile(join(bundle, 'version'), `release v${B}\n`)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('copyServer', () => {
  it('installs the bundled tree with its version, installed-by, and launcher', async () => {
    const { host, calls } = fakeHost()
    expect(await copyServer(host)).toEqual({ ok: true })
    expect(await cliOf(join(dir, 'app'))).toBe('new')
    expect(await text(join(dir, 'version'))).toBe(`release v${B}\n`)
    expect(await text(join(dir, 'installed-by'))).toBe('app\n')
    const launcher = await text(join(dir, 'bin', 'maru'))
    expect(launcher).toContain(LAUNCHER_MARK)
    expect(launcher).toContain(`NODE='${INSTALLED_NODE}'`)
    expect(launcher).toContain(join(dir, 'app', ...BIN))
    expect((await stat(join(dir, 'bin', 'maru'))).mode & 0o111).not.toBe(0)
    expect(await present(join(dir, 'app.next'))).toBe(false)
    expect(calls).toEqual([[host.bundledNode, join(dir, 'app.next', ...BIN), '--help']])
    expect(await readInstalled(host)).toEqual({
      kind: 'present',
      by: 'app',
      version: B,
      agent: true,
    })
  })

  it('refuses a bundle that fails the signature check and writes nothing', async () => {
    const { host } = fakeHost({ unsigned: true })
    const result = await copyServer(host)
    expect(result).toMatchObject({ ok: false })
    expect(await present(join(dir, 'app'))).toBe(false)
    expect(await readInstalled(host)).toEqual({ kind: 'none' })
  })

  it('removes the staged tree when the bundled server does not start', async () => {
    const { host } = fakeHost({
      run: () => ({ code: 1, stdout: '', stderr: 'Error: Cannot find module node-pty\n' }),
    })
    expect(await copyServer(host)).toEqual({
      ok: false,
      reason: 'The bundled Classify Server does not start: Error: Cannot find module node-pty',
    })
    expect(await present(join(dir, 'app.next'))).toBe(false)
    expect(await present(join(dir, 'app'))).toBe(false)
  })
})

describe('startServer', () => {
  it('installs the service with the bundled node and waits for the version', async () => {
    let answers = 0
    const { host, calls } = fakeHost({
      health: () => (++answers < 3 ? null : { version: B, workers: 0 }),
    })
    await copyServer(host)
    calls.length = 0
    expect(await startServer(host, B)).toEqual({ ok: true })
    expect(calls).toEqual([[host.bundledNode, join(dir, 'app', ...BIN), 'service', 'install']])
  })

  it('never passes the Cloudflare Access secret or its env keys to service install', async () => {
    const secret = 'synthetic-access-secret'
    const env = {
      PATH: '/usr/bin:/bin',
      CLASSIFY_CF_ACCESS_CLIENT_ID: 'synthetic-client-id.access',
      CLASSIFY_CF_ACCESS_CLIENT_SECRET: secret,
      MARU_CF_ACCESS_CLIENT_ID: 'legacy-client-id.access',
      MARU_CF_ACCESS_CLIENT_SECRET: 'legacy-access-secret',
    }
    const { host, calls, envs } = fakeHost({ env })
    await copyServer(host)
    calls.length = 0
    envs.length = 0
    expect(await startServer(host, B)).toEqual({ ok: true })
    expect(calls).toEqual([[host.bundledNode, join(dir, 'app', ...BIN), 'service', 'install']])
    expect(JSON.stringify(calls)).not.toContain(secret)
    expect(envs).toEqual([{ PATH: '/usr/bin:/bin' }])
    expect(host.env).toBe(env)
  })

  it('fails with the last line of classify service install', async () => {
    const { host } = fakeHost({
      run: (_command, args) =>
        args.includes('service')
          ? { code: 1, stdout: '', stderr: 'maru: launchctl bootstrap failed\n' }
          : OK,
    })
    await copyServer(host)
    expect(await startServer(host, B)).toEqual({
      ok: false,
      reason: 'classify service install failed: launchctl bootstrap failed',
    })
  })

  it('gives up after 90 seconds without the version', async () => {
    const { host, elapsed } = fakeHost({ health: () => null })
    await copyServer(host)
    expect(await startServer(host, B)).toEqual({
      ok: false,
      reason: 'Classify Server did not answer within 90 s.',
    })
    expect(elapsed()).toBeGreaterThanOrEqual(HEALTH_WAIT_MS)
  })
})

describe('swapServer', () => {
  it('adopts an install.sh server, restarts it, and drops app.previous', async () => {
    await installScriptServer()
    const { host, calls } = fakeHost()
    expect(await readInstalled(host)).toMatchObject({ by: 'script', version: '0.3.9' })
    expect(await swapServer(host, { step: 'swap', restart: 'start' }, B)).toEqual({ ok: true })
    expect(await cliOf(join(dir, 'app'))).toBe('new')
    expect(await present(join(dir, 'app.previous'))).toBe(false)
    expect(await readInstalled(host)).toEqual({
      kind: 'present',
      by: 'app',
      version: B,
      agent: true,
    })
    expect(await text(join(dir, 'bin', 'maru'))).toContain(INSTALLED_NODE)
    expect(calls.at(-1)).toEqual([host.bundledNode, join(dir, 'app', ...BIN), 'service', 'install'])
  })

  it('restarts a running app install with kickstart', async () => {
    await installScriptServer()
    await writeFile(join(dir, 'installed-by'), 'app\n')
    const { host, calls } = fakeHost()
    expect(await swapServer(host, { step: 'swap', restart: 'kickstart' }, B)).toEqual({ ok: true })
    expect(calls.at(-1)).toEqual(['kickstart'])
  })

  it('puts the previous tree and its files back when the new server never reports', async () => {
    await installScriptServer()
    const { host, calls } = fakeHost({ health: () => ({ version: '0.3.9', workers: 0 }) })
    expect(await swapServer(host, { step: 'swap', restart: 'start' }, B)).toEqual({
      ok: false,
      reason: 'Classify Server 0.4.0 did not start, so this Mac keeps 0.3.9.',
    })
    expect(await cliOf(join(dir, 'app'))).toBe('old')
    expect(await text(join(dir, 'version'))).toBe('release v0.3.9\n')
    expect(await text(join(dir, 'installed-by'))).toBeNull()
    expect(await text(join(dir, 'bin', 'maru'))).toBe('#!/bin/sh\n# homebrew launcher\n')
    expect(await present(join(dir, 'app.previous'))).toBe(false)
    expect(await present(join(dir, 'app', '.maru-swap.json'))).toBe(false)
    expect(calls.at(-1)).toEqual(['kickstart'])
    expect(await hasLeftover(dir)).toBe(false)
  })
})

describe('recoverLeftover', () => {
  it('removes a staged app.next', async () => {
    await installScriptServer()
    await tree(join(dir, 'app.next'), 'half')
    expect(await hasLeftover(dir)).toBe(true)
    await recoverLeftover(dir)
    expect(await hasLeftover(dir)).toBe(false)
    expect(await cliOf(join(dir, 'app'))).toBe('old')
  })

  it('puts app.previous back after a crash between the two renames', async () => {
    await installScriptServer()
    await writeFile(
      join(dir, 'app', '.maru-swap.json'),
      JSON.stringify({
        version: 'release v0.3.9\n',
        installedBy: null,
        launcher: '#!/bin/sh\n# homebrew launcher\n',
      }),
    )
    await rename(join(dir, 'app'), join(dir, 'app.previous'))
    await tree(join(dir, 'app.next'), 'new')
    await writeFile(join(dir, 'version'), `release v${B}\n`)
    await recoverLeftover(dir)
    expect(await cliOf(join(dir, 'app'))).toBe('old')
    expect(await text(join(dir, 'version'))).toBe('release v0.3.9\n')
    expect(await hasLeftover(dir)).toBe(false)
  })

  it('puts app.previous back after a crash while the swapped server was checked', async () => {
    await installScriptServer()
    await writeFile(
      join(dir, 'app', '.maru-swap.json'),
      JSON.stringify({
        version: 'release v0.3.9\n',
        installedBy: null,
        launcher: '#!/bin/sh\n# homebrew launcher\n',
      }),
    )
    await rename(join(dir, 'app'), join(dir, 'app.previous'))
    await tree(join(dir, 'app'), 'new')
    await writeFile(join(dir, 'version'), `release v${B}\n`)
    await writeFile(join(dir, 'installed-by'), 'app\n')
    await recoverLeftover(dir)
    expect(await cliOf(join(dir, 'app'))).toBe('old')
    expect(await text(join(dir, 'installed-by'))).toBeNull()
    expect(await text(join(dir, 'bin', 'maru'))).toBe('#!/bin/sh\n# homebrew launcher\n')
  })

  it('drops an app.previous left by a finished server.update', async () => {
    await installScriptServer('release v0.4.0')
    await tree(join(dir, 'app.previous'), 'older')
    await recoverLeftover(dir)
    expect(await cliOf(join(dir, 'app'))).toBe('old')
    expect(await hasLeftover(dir)).toBe(false)
  })
})
