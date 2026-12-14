import type { WorkerAttach, WorkerView as BaseWorkerView, WorkerWhere } from '@chaeyn/maru-jobs'
import type { DeviceChoice } from './server-devices'

export type {
  JobStatus,
  WorkerAttach,
  WorkerCapability,
  WorkerStatus,
  WorkerWhere,
} from '@chaeyn/maru-jobs'

export type WorkerView = BaseWorkerView & {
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

export type WorkerEngineStatus = 'ready' | 'signed-out' | 'unavailable'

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

export type WorkerStartOptions = {
  readonly devices: readonly DeviceChoice[]
  readonly engines: readonly WorkerEngineOption[]
  readonly accounts: readonly WorkerAccountOption[]
  readonly defaultDevice: string | null
  readonly defaultFolder: string | null
}

export type WorkersStartInput = {
  readonly agentId: string
  readonly title?: string
  readonly prompt: string
  readonly engine: string
  readonly device?: string
  readonly folder?: string
  readonly account?: string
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
  terminalAttach: 'workers:terminal-attach',
  terminalInput: 'workers:terminal-input',
  terminalResize: 'workers:terminal-resize',
  terminalScroll: 'workers:terminal-scroll',
  terminalDetach: 'workers:terminal-detach',
  terminalData: 'workers:terminal-data',
  terminalStatus: 'workers:terminal-status',
} as const
