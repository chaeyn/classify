import type { BrowserWindow } from 'electron'
import type { DeviceParams, ErrorCode } from '@chaeyn/maru-protocol'
import {
  LOCAL_LOCATION,
  RUNS_CHANNEL,
  type OpenTerminalInput,
  type OpenTerminalResult,
} from '../../shared/runs'

export type TerminalNewWindow = Pick<BrowserWindow, 'webContents'> & {
  isDestroyed?(): boolean
  show?(): void
  focus?(): void
  restore?(): void
  isMinimized?(): boolean
  isVisible?(): boolean
}

export interface TerminalNewDeps {
  openTerminal(input: OpenTerminalInput, command?: readonly string[]): Promise<OpenTerminalResult>
  window(): TerminalNewWindow | null
}

export type TerminalNewError = Error & { readonly code: ErrorCode }

export function askError(code: ErrorCode, message: string): TerminalNewError {
  return Object.assign(new Error(message), { code })
}

export function createTerminalNewHandler(deps: TerminalNewDeps) {
  return async (
    params: DeviceParams<'terminal.new'>,
    signal?: AbortSignal,
  ): Promise<Record<string, never>> => {
    if (signal?.aborted === true) throw askError('unavailable', 'the terminal request was cancelled')
    const window = deps.window()
    if (
      window === null ||
      window.isDestroyed?.() === true ||
      window.webContents.isDestroyed()
    ) {
      throw askError('unavailable', 'The Maru window is not open on this device.')
    }
    const result = await deps.openTerminal(
      { location: LOCAL_LOCATION, folder: params.folder },
      params.command,
    )
    if (!result.ok) {
      const code: ErrorCode = result.reason.startsWith('Enter a folder') ? 'invalid_params' : 'unavailable'
      throw askError(code, result.reason)
    }
    if (window.webContents.isDestroyed()) {
      throw askError('unavailable', 'The Maru window closed before the terminal opened.')
    }
    window.webContents.send(RUNS_CHANNEL.requestedTerminal, result.terminal.key)
    if (window.isMinimized?.() === true) window.restore?.()
    window.show?.()
    window.focus?.()
    return {}
  }
}
