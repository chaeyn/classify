import type { TaskTierName } from '@chaeyn/classify-protocol'
import type { WorkerAttach, WorkerView as BaseWorkerView, WorkerWhere } from '@chaeyn/classify-jobs'
import type { DeviceChoice } from './server-devices'

export type { JobStatus, WorkerCapability, WorkerStatus } from '@chaeyn/classify-jobs'

export const WORKER_PSTACK_FEATURE = 'worker-pstack'

const WORKER_PSTACK_STATES = ['active', 'loaded', 'missing', 'unsupported', 'disabled'] as const

type WorkerPstackState = (typeof WORKER_PSTACK_STATES)[number]

type WorkerPstackEntry = 'default' | 'explicit'

export type WorkerPstack = {
  readonly state: WorkerPstackState
  readonly version?: string
  readonly entry?: WorkerPstackEntry
  readonly reason?: string
}

export type WorkerPstackMetadata = {
  readonly engines: readonly string[]
  readonly primaryOnly: boolean
  readonly version: string
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

export function parseWorkerPstack(value: unknown): WorkerPstack | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const state = record.state
  if (typeof state !== 'string' || !WORKER_PSTACK_STATES.includes(state as WorkerPstackState)) {
    return undefined
  }
  const version = nonEmptyString(record.version)
  const entry = record.entry === 'default' || record.entry === 'explicit' ? record.entry : undefined
  const reason = nonEmptyString(record.reason)
  return {
    state: state as WorkerPstackState,
    ...(version !== undefined ? { version } : {}),
    ...(entry !== undefined ? { entry } : {}),
    ...(reason !== undefined ? { reason } : {}),
  }
}

export function parseWorkerPstackMetadata(value: unknown): WorkerPstackMetadata | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const rawEngines = record.engines
  if (!Array.isArray(rawEngines)) return null
  if (!rawEngines.every((engine) => nonEmptyString(engine) !== undefined)) return null
  if (typeof record.primaryOnly !== 'boolean') return null
  const version = nonEmptyString(record.version)
  if (version === undefined) return null
  return {
    engines: rawEngines as string[],
    primaryOnly: record.primaryOnly,
    version,
  }
}

export type WorkerView = BaseWorkerView & {
  readonly activity?: string
  readonly conversationId?: string
  readonly teamId?: string
  readonly deviceId?: string
  readonly deviceName?: string
  readonly devicePrimary?: boolean
  readonly placement?: string
  readonly serverTerminal?: boolean
  readonly transcriptConversation?: string
  readonly liveDraft?: string
  readonly codexSignIn?: boolean
  readonly account?: string
  readonly model?: string
  readonly pstack?: WorkerPstack
}

export type JobView = WorkerView

export type WorkersListInput = {
  readonly agentId: string
  readonly sessionKey?: string
  readonly teamId?: string
  readonly memberIds?: readonly string[]
}

export type WorkersGap =
  | 'workspace-list'
  | 'workspace-get'
  | 'files-allowlist'
  | 'cron-runs'
  | 'control-write'
  | 'sessions-send'

export type WorkersSnapshot = {
  readonly agentId: string
  readonly sessionKey: string | null
  readonly teamId?: string | null
  readonly workers: readonly WorkerView[]
  readonly gaps: readonly WorkersGap[]
  readonly fetchedAt: number
  readonly error?: string
}

export type WorkersWatchPush = { readonly watchId: string; readonly snapshot: WorkersSnapshot }

export type WorkersDismissInput = {
  readonly agentId: string
  readonly workerId: string
}

export type WorkersSteerInput = {
  readonly agentId: string
  readonly workerId: string
  readonly text: string
}

export type WorkersStopInput = {
  readonly agentId: string
  readonly workerId: string
}

export type WorkersTakeControlInput = {
  readonly agentId: string
  readonly workerId: string
}

export type WorkersReleaseInput = {
  readonly agentId: string
  readonly workerId: string
}

type WorkerEngineStatus = 'ready' | 'signed-out' | 'unavailable'

export type WorkerEngineOption = {
  readonly id: string
  readonly label: string
  readonly status: WorkerEngineStatus
  readonly reason?: string
}

export type WorkerAccountOption = {
  readonly id: string
  readonly label: string
  readonly signedIn: boolean
}

export type WorkerApiKeyAccountOption = {
  readonly id: string
  readonly label: string
}

export type WorkerEngineInstallState =
  | { readonly state: 'installed'; readonly version: string }
  | { readonly state: 'missing' }
  | { readonly state: 'unknown' }

export type WorkerStartOptions = {
  readonly devices: readonly DeviceChoice[]
  readonly engines: readonly WorkerEngineOption[]
  readonly accounts: readonly WorkerAccountOption[]
  readonly dshAccounts?: readonly WorkerApiKeyAccountOption[]
  readonly defaultDevice: string | null
  readonly defaultFolder: string | null
  readonly pstack?: WorkerPstackMetadata
}

export type WorkerModelOption = {
  readonly id: string
  readonly label: string | null
}

export type WorkerModelAccount = {
  readonly account: string
  readonly state: 'fresh' | 'refreshing' | 'stale' | 'failed'
  readonly models: readonly WorkerModelOption[]
  readonly reason?: string
  readonly error?: string
}

export type WorkerModelDefault = {
  readonly scope: 'workspace' | 'bot'
  readonly target: string
  readonly engine?: string
  readonly model?: string
}

export type WorkerTaskModel = {
  readonly model: string
  readonly account?: string
}

export type WorkerTaskTier = {
  readonly model: WorkerTaskModel | null
}

export type WorkerTaskTables = Record<TaskTierName, WorkerTaskTier>

export type WorkerModelsResult =
  | { readonly ok: true; readonly accounts: readonly WorkerModelAccount[] }
  | { readonly ok: false; readonly error: string }

export type WorkerDefaultsResult =
  | { readonly ok: true; readonly defaults: readonly WorkerModelDefault[] }
  | { readonly ok: false; readonly error: string }

export type WorkerSettingsResult =
  | {
      readonly ok: true
      readonly folder: string | null
      readonly tasks: WorkerTaskTables | null
    }
  | { readonly ok: false; readonly error: string }

export type WorkerStartModels = {
  readonly models: WorkerModelsResult
  readonly defaults: WorkerDefaultsResult
  readonly settings: WorkerSettingsResult
}

export type WorkersStartInput = {
  readonly agentId: string
  readonly title?: string
  readonly prompt: string
  readonly engine: string
  readonly device?: string
  readonly folder?: string
  readonly account?: string
  readonly model?: string
  readonly withoutPstack?: boolean
}

export type WorkersSwitchInput = {
  readonly agentId: string
  readonly workerId: string
  readonly account: string
}

export type WorkersStartResult =
  | { readonly ok: true; readonly worker: WorkerView }
  | { readonly ok: false; readonly error: string }

export type WorkersControlResult =
  { readonly ok: true } | { readonly ok: false; readonly error: string }

export type WorkersTakeControlResult =
  | {
      readonly ok: true
      readonly attach: WorkerAttach
      readonly where: WorkerWhere
    }
  | { readonly ok: false; readonly error: string }

export type WorkerTerminalMode = 'watch' | 'control'

export type WorkerTerminalAttachInput = {
  readonly agentId: string
  readonly workerId: string
  readonly mode: WorkerTerminalMode
  readonly cols: number
  readonly rows: number
  readonly execId?: string
}

export type WorkerTerminalAttachResult =
  | { readonly ok: true; readonly sessionId: string; readonly mode: WorkerTerminalMode }
  | { readonly ok: false; readonly error: string }

export type WorkerTerminalStatus = 'connected' | 'disconnected'

export type WorkerTerminalDataPush = { readonly sessionId: string; readonly data: string }

export type WorkerTerminalStatusPush = {
  readonly sessionId: string
  readonly status: WorkerTerminalStatus
}

export interface WorkersApi {
  list(input: WorkersListInput): Promise<WorkersSnapshot>
  watch(input: WorkersListInput, callback: (snapshot: WorkersSnapshot) => void): () => void
  dismiss(input: WorkersDismissInput): Promise<WorkersControlResult>
  steer(input: WorkersSteerInput): Promise<WorkersControlResult>
  stop(input: WorkersStopInput): Promise<WorkersControlResult>
  takeControl(input: WorkersTakeControlInput): Promise<WorkersTakeControlResult>
  release(input: WorkersReleaseInput): Promise<WorkersControlResult>
  rerun(input: WorkersStopInput): Promise<WorkersControlResult>
  switchAccount?(input: WorkersSwitchInput): Promise<WorkersControlResult>
  skipExec?(execId: string): Promise<WorkersControlResult>
  start?(input: WorkersStartInput): Promise<WorkersStartResult>
  startOptions?(): Promise<WorkerStartOptions>
  startModels?(): Promise<WorkerStartModels>
  dshInstall?(): Promise<WorkerEngineInstallState>
  terminalAttach?(input: WorkerTerminalAttachInput): Promise<WorkerTerminalAttachResult>
  terminalInput?(sessionId: string, data: string): void
  terminalResize?(sessionId: string, cols: number, rows: number): void
  terminalScroll?(sessionId: string, lines: number): void
  terminalDetach?(sessionId: string): void
  onTerminalData?(sessionId: string, callback: (data: string) => void): () => void
  onTerminalStatus?(sessionId: string, callback: (status: WorkerTerminalStatus) => void): () => void
}

export const WORKERS_CHANNELS = {
  list: 'workers:list',
  watch: 'workers:watch-start',
  watchPush: 'workers:watch-push',
  watchStop: 'workers:watch-stop',
  dismiss: 'workers:dismiss',
  steer: 'workers:steer',
  stop: 'workers:stop',
  takeControl: 'workers:take-control',
  release: 'workers:release',
  rerun: 'workers:rerun',
  switchAccount: 'workers:switch-account',
  skipExec: 'workers:skip-exec',
  start: 'workers:start',
  startOptions: 'workers:start-options',
  startModels: 'workers:start-models',
  dshInstall: 'workers:dsh-install',
  terminalAttach: 'workers:terminal-attach',
  terminalInput: 'workers:terminal-input',
  terminalResize: 'workers:terminal-resize',
  terminalScroll: 'workers:terminal-scroll',
  terminalDetach: 'workers:terminal-detach',
  terminalData: 'workers:terminal-data',
  terminalStatus: 'workers:terminal-status',
} as const
