import {
  RUNS_CHANNEL as RUNNER_CHANNEL,
  type RunsApi as RunnerApi,
  type SessionKey,
} from '@chaeyn/classify-runner/model'
import type { RemoteShell } from './remote-shell'
import type { TerminalDropInput, TerminalDropResult, TerminalDropTarget } from './terminal-drop'

export * from '@chaeyn/classify-runner/model'

export const RUNS_CHANNEL = {
  ...RUNNER_CHANNEL,
  remote: 'runs:remote',
  placeFiles: 'runs:place-files',
} as const

export interface RunsApi extends RunnerApi {
  onRemote(key: SessionKey, callback: (remote: RemoteShell | null) => void): () => void
  placeFiles(target: TerminalDropTarget, input: TerminalDropInput): Promise<TerminalDropResult>
}
