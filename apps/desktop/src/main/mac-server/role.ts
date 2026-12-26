import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { ShellExec } from '@chaeyn/classify-runner'
import type { ClassifyServerPairResult, ClassifyServerReach } from '../../shared/connection'
import type { MacServerRole } from '../../shared/mac-server'
import type { CloudflareAccess } from '../connection/config'
import { issuePairCode } from '../setup/server-install'
import { joinEnvironment, normalizeCloudflareAccess } from './access'
import { lastLine, serverLayout, type RunResult, type StepResult } from './install'

export type RoleServer = {
  connected(): boolean
  reach(): ClassifyServerReach | null
  addJoined(name: string): Promise<string>
  revoke(device: string): Promise<void>
  pairAt(reach: ClassifyServerReach, code: string): Promise<ClassifyServerPairResult>
}

export type RoleDeps = {
  readonly dir: string
  readonly port: number
  readonly deviceName: string
  readonly exec: ShellExec
  readonly server: RoleServer
  readonly signal: AbortSignal
  readonly env?: NodeJS.ProcessEnv
  cloudflareAccess?(): Promise<CloudflareAccess | undefined>
  run(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<RunResult>
  installService(): Promise<StepResult>
  stopService(): Promise<void>
  computerName(): Promise<string>
  sleep?(ms: number): Promise<void>
}

export type RoleOutcome =
  | { readonly ok: true; readonly role: MacServerRole }
  | { readonly ok: false; readonly step: 'connect' | 'join'; readonly reason: string }

export function matchesKeyReachPrimary(primary: string, server: string): boolean {
  return primary === `classify://${server}` || primary === `maru://${server}`
}

export function joinReachText(reach: ClassifyServerReach): string {
  if (reach.kind === 'ssh') return `ssh:${reach.host}:${String(reach.port)}`
  if (reach.kind === 'key') return `maru://${reach.server}`
  const url = new URL(reach.url)
  return `${url.protocol}//${url.host}`
}

export async function connectThisMac(deps: RoleDeps): Promise<RoleOutcome> {
  const code = await issuePairCode({
    exec: deps.exec,
    deviceName: deps.deviceName,
    signal: deps.signal,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  })
  if (!code) {
    return {
      ok: false,
      step: 'connect',
      reason: 'Classify Server on this Mac did not give a pairing code.',
    }
  }
  const paired = await deps.server.pairAt(
    { kind: 'address', url: `ws://127.0.0.1:${String(deps.port)}` },
    code,
  )
  return paired.ok
    ? { ok: true, role: 'main' }
    : { ok: false, step: 'connect', reason: paired.error }
}

export async function joinThisMac(deps: RoleDeps): Promise<RoleOutcome> {
  const reach = deps.server.reach()
  if (reach === null || !deps.server.connected()) return { ok: true, role: 'alone' }
  let code: string
  try {
    code = await deps.server.addJoined(await deps.computerName())
  } catch (error) {
    if (error instanceof FeatureMissingError) return { ok: true, role: 'alone' }
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      step: 'join',
      reason: `The main device did not add this Mac: ${message}`,
    }
  }
  await deps.stopService()
  const access = await readCloudflareAccess(deps)
  const joined = await deps.run(
    serverLayout(deps.dir).launcher,
    ['join', joinReachText(reach), '--code', code],
    joinEnvironment(deps.env ?? {}, access),
  )
  if (joined.code !== 0) return { ok: false, step: 'join', reason: lastLine(joined) }
  const started = await deps.installService()
  if (!started.ok) return { ok: false, step: 'join', reason: started.reason }
  return { ok: true, role: 'joined' }
}

async function readCloudflareAccess(deps: RoleDeps): Promise<CloudflareAccess | undefined> {
  if (deps.cloudflareAccess === undefined) return undefined
  try {
    return normalizeCloudflareAccess(await deps.cloudflareAccess())
  } catch {
    return undefined
  }
}

export async function rejoinThisMac(deps: RoleDeps, device: string): Promise<RoleOutcome> {
  try {
    await deps.server.revoke(device)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      step: 'join',
      reason: `The main device did not remove the old row: ${message}`,
    }
  }
  return joinThisMac(deps)
}
