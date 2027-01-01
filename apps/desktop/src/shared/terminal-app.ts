import { supportsAppOnlyTerminal } from '@chaeyn/classify-protocol'
import type { ClassifyServerStatus } from './connection'

export const TERMINAL_APP_ONLY_GUIDANCE =
  'Update or reconnect Classify Server to use the in-app Classify terminal.'

export function serverAllowsTerminalApp(status: ClassifyServerStatus): boolean {
  return status.kind === 'connected' && supportsAppOnlyTerminal(status.features)
}
