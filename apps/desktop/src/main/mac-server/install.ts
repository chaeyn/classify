import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { shellQuote } from '@chaeyn/classify-runner'
import { stripCloudflareAccessEnv } from './access'
import type { InstallStep, InstalledServer } from './plan'
import { versionOfLine } from './plan'

export type RunResult = {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

export type ServerHealth = { readonly version: string; readonly workers: number }

export type MacServerHost = {
  readonly dir: string
  readonly dataDir: string
  readonly env: NodeJS.ProcessEnv
  readonly bundle: string
  readonly bundledNode: string
  readonly installedNode: string
  copyTree(from: string, to: string): Promise<void>
  run(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<RunResult>
  verifyBundle(): Promise<string | null>
  agentLoaded(): Promise<boolean>
  restart(): Promise<RunResult>
  stopAgent(): Promise<void>
  health(): Promise<ServerHealth | null>
  sleep(ms: number): Promise<void>
  now(): number
}

export type StepResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export const HEALTH_WAIT_MS = 90_000
const HEALTH_POLL_MS = 1000
export const LAUNCHER_MARK = '# maru-server-launcher'
const SWAP_RECORD = '.maru-swap.json'
const OK: StepResult = { ok: true }

export function serverLayout(dir: string) {
  return {
    app: join(dir, 'app'),
    next: join(dir, 'app.next'),
    previous: join(dir, 'app.previous'),
    version: join(dir, 'version'),
    installedBy: join(dir, 'installed-by'),
    launcher: join(dir, 'bin', 'maru'),
    cli: (tree: string) => join(tree, 'apps', 'server', 'dist', 'cli', 'bin.js'),
  }
}

function launcherText(dir: string, node: string): string {
  return [
    '#!/bin/sh',
    LAUNCHER_MARK,
    'set -eu',
    `NODE=${shellQuote(node)}`,
    'if [ ! -x "${NODE}" ]; then',
    '  NODE=node',
    'fi',
    `exec "\${NODE}" ${shellQuote(serverLayout(dir).cli(serverLayout(dir).app))} "$@"`,
    '',
  ].join('\n')
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

async function writeAtomic(path: string, text: string, mode = 0o644): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.new.${String(process.pid)}`
  await writeFile(temporary, text, { mode })
  await chmod(temporary, mode)
  await rename(temporary, path)
}

async function writeOrRemove(path: string, text: string | null, mode?: number): Promise<void> {
  if (text === null) await rm(path, { force: true })
  else await writeAtomic(path, text, mode)
}

export function lastLine(result: RunResult): string {
  const lines = `${result.stdout}\n${result.stderr}`
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const line = lines.at(-1) ?? `exit ${String(result.code)}`
  return line.replace(/^(?:maru|classify): /, '')
}

export async function readInstalled(host: MacServerHost): Promise<InstalledServer> {
  const layout = serverLayout(host.dir)
  if (!(await exists(layout.app)) || !(await exists(layout.launcher))) return { kind: 'none' }
  const line = await readText(layout.version)
  const by = (await readText(layout.installedBy))?.trim() === 'app' ? 'app' : 'script'
  return {
    kind: 'present',
    by,
    version: line === null ? null : versionOfLine(line),
    agent: await host.agentLoaded(),
  }
}

export async function hasLeftover(dir: string): Promise<boolean> {
  const layout = serverLayout(dir)
  return (await exists(layout.next)) || (await exists(layout.previous))
}

type SwapRecord = {
  readonly version: string | null
  readonly installedBy: string | null
  readonly launcher: string | null
}

function parseRecord(text: string | null): SwapRecord | null {
  if (text === null) return null
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    const field = (value: unknown) => (typeof value === 'string' ? value : null)
    return {
      version: field(raw['version']),
      installedBy: field(raw['installedBy']),
      launcher: field(raw['launcher']),
    }
  } catch {
    return null
  }
}

async function putPreviousBack(dir: string): Promise<void> {
  const layout = serverLayout(dir)
  const record = parseRecord(await readText(join(layout.previous, SWAP_RECORD)))
  if (record === null && (await exists(layout.app))) {
    await rm(layout.previous, { recursive: true, force: true })
    return
  }
  await rm(layout.app, { recursive: true, force: true })
  await rename(layout.previous, layout.app)
  if (record === null) return
  await writeOrRemove(layout.version, record.version)
  await writeOrRemove(layout.installedBy, record.installedBy)
  await writeOrRemove(layout.launcher, record.launcher, 0o755)
  await rm(join(layout.app, SWAP_RECORD), { force: true })
}

export async function recoverLeftover(dir: string): Promise<void> {
  const layout = serverLayout(dir)
  await rm(layout.next, { recursive: true, force: true })
  if (await exists(layout.previous)) await putPreviousBack(dir)
}

async function stage(host: MacServerHost): Promise<StepResult> {
  const layout = serverLayout(host.dir)
  const refused = await host.verifyBundle()
  if (refused !== null) return { ok: false, reason: refused }
  await rm(layout.next, { recursive: true, force: true })
  await mkdir(host.dir, { recursive: true })
  try {
    await host.copyTree(join(host.bundle, 'app'), layout.next)
  } catch (error) {
    await rm(layout.next, { recursive: true, force: true })
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `Could not copy Classify Server into ${host.dir}: ${reason}` }
  }
  const checked = await host.run(host.bundledNode, [layout.cli(layout.next), '--help'])
  if (checked.code === 0) return OK
  await rm(layout.next, { recursive: true, force: true })
  return { ok: false, reason: `The bundled Classify Server does not start: ${lastLine(checked)}` }
}

async function writeInstallFiles(host: MacServerHost): Promise<void> {
  const layout = serverLayout(host.dir)
  const line = await readFile(join(host.bundle, 'version'), 'utf8')
  await writeAtomic(layout.version, line.endsWith('\n') ? line : `${line}\n`)
  await writeAtomic(layout.installedBy, 'app\n')
  await writeAtomic(layout.launcher, launcherText(host.dir, host.installedNode), 0o755)
}

async function waitForVersion(host: MacServerHost, version: string): Promise<boolean> {
  const deadline = host.now() + HEALTH_WAIT_MS
  for (;;) {
    const health = await host.health()
    if (health?.version === version) return true
    if (host.now() >= deadline) return false
    await host.sleep(HEALTH_POLL_MS)
  }
}

export async function serviceInstall(host: MacServerHost): Promise<StepResult> {
  const layout = serverLayout(host.dir)
  const result = await host.run(
    host.bundledNode,
    [layout.cli(layout.app), 'service', 'install'],
    stripCloudflareAccessEnv(host.env),
  )
  return result.code === 0
    ? OK
    : { ok: false, reason: `classify service install failed: ${lastLine(result)}` }
}

export async function copyServer(host: MacServerHost): Promise<StepResult> {
  const layout = serverLayout(host.dir)
  const staged = await stage(host)
  if (!staged.ok) return staged
  await rm(layout.app, { recursive: true, force: true })
  await rename(layout.next, layout.app)
  await writeInstallFiles(host)
  return OK
}

export async function startServer(host: MacServerHost, version: string): Promise<StepResult> {
  const installed = await serviceInstall(host)
  if (!installed.ok) return installed
  if (await waitForVersion(host, version)) return OK
  return {
    ok: false,
    reason: `Classify Server did not answer within ${String(HEALTH_WAIT_MS / 1000)} s.`,
  }
}

async function restartWith(
  host: MacServerHost,
  restart: 'kickstart' | 'start',
): Promise<StepResult> {
  if (restart === 'start') return serviceInstall(host)
  const result = await host.restart()
  return result.code === 0
    ? OK
    : { ok: false, reason: `Classify Server did not restart: ${lastLine(result)}` }
}

export async function swapServer(
  host: MacServerHost,
  step: Extract<InstallStep, { step: 'swap' }>,
  version: string,
): Promise<StepResult> {
  const layout = serverLayout(host.dir)
  const staged = await stage(host)
  if (!staged.ok) return staged
  const before = await readText(layout.version)
  const record: SwapRecord = {
    version: before,
    installedBy: await readText(layout.installedBy),
    launcher: await readText(layout.launcher),
  }
  await writeFile(join(layout.app, SWAP_RECORD), JSON.stringify(record))
  await rm(layout.previous, { recursive: true, force: true })
  await rename(layout.app, layout.previous)
  await rename(layout.next, layout.app)
  await writeInstallFiles(host)
  const restarted = await restartWith(host, step.restart)
  if (restarted.ok && (await waitForVersion(host, version))) {
    await rm(layout.previous, { recursive: true, force: true })
    return OK
  }
  await putPreviousBack(host.dir)
  await host.restart()
  const kept = (before === null ? null : versionOfLine(before)) ?? 'the version it had'
  const why = restarted.ok ? '' : ` ${restarted.reason}`
  return {
    ok: false,
    reason: `Classify Server ${version} did not start, so this Mac keeps ${kept}.${why}`,
  }
}
