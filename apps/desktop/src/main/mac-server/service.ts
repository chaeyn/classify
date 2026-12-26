import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CloudflareAccess, SettingsFile } from '../connection/config'
import {
  isLoopbackUrl,
  CLASSIFY_SERVER_PORT,
  type ClassifyServerReach,
} from '../../shared/connection'
import type {
  CliLink,
  MacServerResult,
  MacServerStatus,
  MacServerStep,
  MacServerView,
} from '../../shared/mac-server'
import type { UpdateRestart } from '../../shared/updater'
import type { ClassifyServerService } from '../server/service'
import type { JoinRecordView } from '../server/this-mac'
import { normalizeCloudflareAccess, syncCloudflareAccessFile } from './access'
import { addToPath, checkCli, linkCli, type CliDeps } from './cli-link'
import {
  copyServer,
  hasLeftover,
  lastLine,
  readInstalled,
  recoverLeftover,
  serviceInstall,
  startServer,
  swapServer,
  type MacServerHost,
  type StepResult,
} from './install'
import {
  planMacServer,
  versionOfLine,
  type AppPairing,
  type InstallStep,
  type JoinState,
  type MacServerFacts,
  type RoleStep,
} from './plan'
import {
  connectThisMac,
  joinThisMac,
  matchesKeyReachPrimary,
  rejoinThisMac,
  type RoleDeps,
  type RoleOutcome,
  type RoleServer,
} from './role'

export const WAIT_RECHECK_MS = 5 * 60 * 1000
export const MAIN_REFUSAL = 'This Mac is the main device. Move it to another device first.'
export const REJOIN_OFFLINE = 'Connect to the main device first, then join again.'

export type MacServerLink = RoleServer & {
  onChange(listener: () => void): () => void
  stopDaemon(): Promise<void>
}

type MacServerManagerDeps = {
  readonly supported: boolean
  readonly host: MacServerHost
  readonly prefs: SettingsFile
  readonly link: MacServerLink
  readonly cli: CliDeps
  readonly role: Pick<RoleDeps, 'port' | 'deviceName' | 'exec' | 'computerName' | 'sleep'>
  readonly cloudflareAccess?: () => Promise<CloudflareAccess | undefined>
  joinRecord(): Promise<JoinRecordView | null>
  log?(message: string): void
  setTimer?(run: () => void, ms: number): () => void
}

export type MacServerManager = {
  view(): MacServerView
  run(): Promise<void>
  setRun(run: boolean): Promise<MacServerResult>
  linkCli(): Promise<MacServerResult>
  addToPath(): Promise<MacServerResult>
  ownsServer(): boolean
  ownDaemon(): Promise<string | null>
  update(): Promise<UpdateRestart>
  rejoin(): Promise<MacServerResult>
  onChange(listener: (view: MacServerView) => void): () => void
  stop(): void
}

function pairingOf(reach: ClassifyServerReach | null): AppPairing {
  if (reach === null) return 'none'
  return reach.kind === 'address' && isLoopbackUrl(reach.url) ? 'this-mac' : 'other'
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

function primaryReach(primary: string): ClassifyServerReach | null {
  const ssh = /^ssh:([^:\s]+)(?::(\d{1,5}))?$/.exec(primary)
  if (ssh?.[1] === undefined) return null
  return {
    kind: 'ssh',
    host: ssh[1],
    port: ssh[2] === undefined ? CLASSIFY_SERVER_PORT : Number(ssh[2]),
  }
}

export function joinStateOf(
  record: JoinRecordView | null,
  reach: ClassifyServerReach | null,
): JoinState {
  if (record === null) return 'none'
  if (!record.keyMatches) return 'mismatch'
  if (reach === null) return 'other-primary'
  const joined = record.reach ?? primaryReach(record.primary)
  if (reach.kind === 'ssh') {
    return joined?.kind === 'ssh' && joined.host === reach.host && joined.port === reach.port
      ? 'this-primary'
      : 'other-primary'
  }
  if (reach.kind === 'key') {
    return matchesKeyReachPrimary(record.primary, reach.server) ||
      (joined?.kind === 'key' && joined.server === reach.server)
      ? 'this-primary'
      : 'other-primary'
  }
  const wanted = hostOf(reach.url)
  const have = hostOf(joined?.kind === 'address' ? joined.url : record.primary)
  return wanted !== null && wanted === have ? 'this-primary' : 'other-primary'
}

function readRun(prefs: SettingsFile): boolean {
  try {
    return (JSON.parse(prefs.read() ?? '{}') as { run?: unknown }).run !== false
  } catch {
    return true
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createMacServerManager(deps: MacServerManagerDeps): MacServerManager {
  const { host } = deps
  const log = deps.log ?? (() => undefined)
  const setTimer =
    deps.setTimer ??
    ((run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    })
  const listeners = new Set<(view: MacServerView) => void>()
  let status: MacServerStatus = !deps.supported
    ? { kind: 'unsupported' }
    : readRun(deps.prefs)
      ? { kind: 'working', step: 'start', version: '' }
      : { kind: 'off' }
  let cli: CliLink | null = null
  let installedByApp = false
  let running: Promise<void> | null = null
  let again = false
  let rejoinWanted = false
  let cancelWait: (() => void) | null = null
  let syncedReach: string | null = null
  const controller = new AbortController()

  const view = (): MacServerView => ({ status, run: readRun(deps.prefs), cli })

  function publish(next: MacServerStatus): void {
    status = next
    const current = view()
    for (const listener of listeners) listener(current)
  }

  async function refreshCli(): Promise<void> {
    const installed = await readInstalled(host).catch(() => ({ kind: 'none' }) as const)
    cli = installed.kind === 'present' ? await checkCli(deps.cli).catch(() => null) : null
    publish(status)
  }

  async function readFacts(): Promise<MacServerFacts> {
    if (!deps.supported) return { kind: 'unsupported' }
    if (!readRun(deps.prefs)) return { kind: 'off' }
    const line = await readFile(join(host.bundle, 'version'), 'utf8').catch(() => '')
    const bundled = versionOfLine(line)
    if (bundled === null) return { kind: 'unsupported' }
    const reach = deps.link.reach()
    const installed = await readInstalled(host)
    installedByApp = installed.kind === 'present' && installed.by === 'app'
    return {
      kind: 'on',
      bundled,
      installed,
      leftover: await hasLeftover(host.dir),
      pairing: pairingOf(reach),
      join: joinStateOf(await deps.joinRecord(), reach),
    }
  }

  async function runStep(step: InstallStep, version: string): Promise<StepResult> {
    switch (step.step) {
      case 'copy':
        return copyServer(host)
      case 'start':
        return startServer(host, version)
      case 'swap':
        return swapServer(host, step, version)
    }
  }

  const reachKey = () => JSON.stringify(deps.link.reach())

  async function readAccess(): Promise<CloudflareAccess | undefined> {
    if (deps.cloudflareAccess === undefined) return undefined
    try {
      return normalizeCloudflareAccess(await deps.cloudflareAccess())
    } catch {
      log('Cloudflare Access could not be read, so it is treated as not set')
      return undefined
    }
  }

  async function syncAccessFile(): Promise<
    | { readonly ok: true; readonly changed: boolean }
    | { readonly ok: false; readonly reason: string }
  > {
    const access = await readAccess()
    try {
      const changed = await syncCloudflareAccessFile(host.dataDir, access)
      if (changed)
        log(`Cloudflare Access ${access === undefined ? 'not set' : 'set'} for the joined server`)
      return { ok: true, changed }
    } catch (error) {
      return {
        ok: false,
        reason: `Could not save the Cloudflare Access token: ${errorText(error)}`,
      }
    }
  }

  async function syncJoinedAccess(): Promise<StepResult> {
    const synced = await syncAccessFile()
    if (!synced.ok) return { ok: false, reason: synced.reason }
    const reach = reachKey()
    const reachChanged = syncedReach !== null && syncedReach !== reach
    syncedReach = reach
    if (synced.changed || reachChanged) {
      const restarted = await host.restart()
      if (restarted.code !== 0) {
        return { ok: false, reason: `Classify Server did not restart: ${lastLine(restarted)}` }
      }
    }
    return { ok: true }
  }

  function roleDeps(): RoleDeps {
    return {
      ...deps.role,
      dir: host.dir,
      env: host.env,
      cloudflareAccess: readAccess,
      server: deps.link,
      signal: controller.signal,
      run: (command, args, env) => host.run(command, args, env),
      installService: async () => {
        const synced = await syncAccessFile()
        if (!synced.ok) return { ok: false, reason: synced.reason }
        syncedReach = reachKey()
        return serviceInstall(host)
      },
      stopService: () => host.stopAgent(),
    }
  }

  async function runRole(role: RoleStep, version: string): Promise<RoleOutcome> {
    if (role === 'main' || role === 'joined') return { ok: true, role }
    publish({ kind: 'working', step: role, version })
    return role === 'connect' ? connectThisMac(roleDeps()) : joinThisMac(roleDeps())
  }

  async function rejoin(version: string): Promise<boolean> {
    const device = (await deps.joinRecord())?.device
    if (device === undefined) return true
    publish({ kind: 'working', step: 'join', version })
    const outcome = await rejoinThisMac(roleDeps(), device)
    if (!outcome.ok) publish({ kind: 'failed', step: outcome.step, reason: outcome.reason })
    return outcome.ok
  }

  async function execute(plan: Extract<ReturnType<typeof planMacServer>, { kind: 'run' }>) {
    let step: MacServerStep = 'copy'
    try {
      for (const next of plan.steps) {
        step = next.step
        if (next.step === 'swap') {
          const health = await host.health()
          if (health !== null && health.workers > 0) {
            publish({ kind: 'waiting', version: plan.bundled, workers: health.workers })
            cancelWait = setTimer(() => void run(), WAIT_RECHECK_MS)
            return
          }
        }
        publish({ kind: 'working', step, version: plan.bundled })
        const result = await runStep(next, plan.bundled)
        if (!result.ok) {
          publish({ kind: 'failed', step, reason: result.reason })
          return
        }
      }
      if (plan.steps.some((next) => next.step !== 'start')) {
        installedByApp = true
        const linked = await linkCli(deps.cli).catch((error: unknown) => ({
          ok: false as const,
          error: errorText(error),
        }))
        if (!linked.ok) log(`classify command not linked: ${linked.error}`)
      }
      step = plan.role === 'join' ? 'join' : 'connect'
      const role = await runRole(plan.role, plan.bundled)
      if (!role.ok) {
        publish({ kind: 'failed', step: role.step, reason: role.reason })
        return
      }
      if (role.role === 'joined') {
        const synced = await syncJoinedAccess()
        if (!synced.ok) {
          publish({ kind: 'failed', step: 'join', reason: synced.reason })
          return
        }
      }
      publish({
        kind: 'ready',
        version: plan.newer ?? plan.bundled,
        role: role.role,
        newer: plan.newer !== null,
      })
    } catch (error) {
      publish({ kind: 'failed', step, reason: errorText(error) })
    }
  }

  async function runOnce(): Promise<void> {
    cancelWait?.()
    cancelWait = null
    for (let pass = 0; pass < 3; pass += 1) {
      const facts = await readFacts().catch((error: unknown) => {
        publish({ kind: 'failed', step: 'copy', reason: errorText(error) })
        return null
      })
      if (facts === null) return
      const plan = planMacServer(facts)
      if (plan.kind === 'unsupported' || plan.kind === 'off') {
        publish(plan)
        return
      }
      if (plan.kind === 'recover') {
        const recovered = await recoverLeftover(host.dir).then(
          () => true,
          (error: unknown) => {
            publish({ kind: 'failed', step: 'swap', reason: errorText(error) })
            return false
          },
        )
        if (!recovered) return
        continue
      }
      if (plan.kind === 'mismatch') {
        if (!rejoinWanted) {
          publish({ kind: 'mismatch' })
          return
        }
        rejoinWanted = false
        if (!(await rejoin(plan.bundled))) return
        continue
      }
      await execute(plan)
      await refreshCli()
      return
    }
  }

  function run(): Promise<void> {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        await runOnce()
      } while (again)
    })().finally(() => {
      running = null
    })
    return running
  }

  let lastReach = JSON.stringify(deps.link.reach())
  let lastConnected = deps.link.connected()
  const stopLink = deps.link.onChange(() => {
    const reach = JSON.stringify(deps.link.reach())
    const connected = deps.link.connected()
    const reachChanged = reach !== lastReach
    const joinNow =
      connected && !lastConnected && status.kind === 'ready' && status.role === 'alone'
    lastReach = reach
    lastConnected = connected
    if (status.kind === 'unsupported' || status.kind === 'off') return
    if (reachChanged || joinNow) void run()
  })

  return {
    view,
    run,
    async setRun(on) {
      if (!deps.supported) {
        return { ok: false, error: 'This build of Classify does not run Classify Server.' }
      }
      if (on) {
        deps.prefs.write(`${JSON.stringify({ run: true }, null, 2)}\n`)
        void run()
        return { ok: true }
      }
      if (pairingOf(deps.link.reach()) === 'this-mac') return { ok: false, error: MAIN_REFUSAL }
      deps.prefs.write(`${JSON.stringify({ run: false }, null, 2)}\n`)
      cancelWait?.()
      cancelWait = null
      syncedReach = null
      await deps.link.stopDaemon().catch((error: unknown) => {
        log(`machine.daemon.stop failed: ${errorText(error)}`)
      })
      await host.stopAgent()
      publish({ kind: 'off' })
      return { ok: true }
    },
    async linkCli() {
      const result = await linkCli(deps.cli).catch((error: unknown) => ({
        ok: false as const,
        error: errorText(error),
      }))
      await refreshCli()
      return result
    },
    async addToPath() {
      const result = await addToPath(deps.cli).catch((error: unknown) => ({
        ok: false as const,
        error: errorText(error),
      }))
      await refreshCli()
      return result
    },
    ownsServer: () =>
      deps.supported && installedByApp && pairingOf(deps.link.reach()) === 'this-mac',
    async ownDaemon() {
      if (!deps.supported || !installedByApp) return null
      return (await deps.joinRecord())?.device ?? null
    },
    async update() {
      await run()
      switch (status.kind) {
        case 'waiting':
          return {
            ok: false,
            message: `Classify Server on this Mac waits for ${String(status.workers)} ${status.workers === 1 ? 'Worker' : 'Workers'} to finish.`,
          }
        case 'failed':
          return { ok: false, message: status.reason }
        default:
          return { ok: true }
      }
    },
    async rejoin() {
      if (deps.link.reach() === null || !deps.link.connected()) {
        return { ok: false, error: REJOIN_OFFLINE }
      }
      rejoinWanted = true
      await run()
      rejoinWanted = false
      return status.kind === 'failed' ? { ok: false, error: status.reason } : { ok: true }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      controller.abort()
      cancelWait?.()
      stopLink()
    },
  }
}

export function macServerLink(
  server: Pick<ClassifyServerService, 'stored' | 'view' | 'onView' | 'call' | 'pairAt'>,
): MacServerLink {
  return {
    reach: () => server.stored()?.reach ?? null,
    connected: () => server.view().status.kind === 'connected',
    onChange: (listener) => server.onView(() => listener()),
    async addJoined(name) {
      const result = await server.call('device.add', { kind: 'joined', name, key: randomUUID() })
      if (result.kind !== 'joined') throw new Error('The main device answered without a code.')
      return result.code
    },
    async revoke(device) {
      await server.call('device.revoke', { id: device, key: randomUUID() })
    },
    pairAt: (reach, code) => server.pairAt(reach, code),
    async stopDaemon() {
      const self = server.stored()?.device
      if (!self || server.view().status.kind !== 'connected') return
      const { machines } = await server.call('machine.list', {})
      const mine = machines.find((machine) => machine.app?.id === self)
      if (mine?.daemon?.kind !== 'joined') return
      await server.call('machine.daemon.stop', { id: mine.id, key: randomUUID() })
    },
  }
}
