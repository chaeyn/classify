import {
  LOCAL_LOCATION,
  parseAbsolutePath,
  parseLocationId,
  type LocationId,
  type SessionKey,
} from '../../shared/runs'
import { openSessionInPane } from '../workspace/workspaceStore'
import { preloadGhosttyModule } from './terminal/ghosttyModule'
import { beginTerminalOpen, bindTerminalOpen } from './terminal/terminalOpenTiming'
import { sessionOpened } from './useRuns'
import { t } from '../i18n'

export type TerminalPlace = { readonly location: LocationId; readonly folder: string }

const LAST_TERMINAL_KEY = 'maru.last-terminal'

const HOME: TerminalPlace = { location: LOCAL_LOCATION, folder: '~' }

export function lastTerminalPlace(): TerminalPlace {
  try {
    const raw = window.localStorage.getItem(LAST_TERMINAL_KEY)
    if (!raw) return HOME
    const parsed = JSON.parse(raw) as { location?: unknown; folder?: unknown }
    const location = parseLocationId(parsed.location)
    const folder = parseAbsolutePath(parsed.folder)
    return location && folder ? { location, folder } : HOME
  } catch {
    return HOME
  }
}

function rememberTerminalPlace(place: TerminalPlace): void {
  try {
    window.localStorage.setItem(LAST_TERMINAL_KEY, JSON.stringify(place))
  } catch {} // oxlint-disable-line no-empty
}

type NewTerminalResult =
  { readonly ok: true; readonly key: SessionKey } | { readonly ok: false; readonly reason: string }

export async function openNewTerminal(
  opts: { place?: TerminalPlace; intoPaneId?: string } = {},
): Promise<NewTerminalResult> {
  const trace = beginTerminalOpen()
  trace.mark('keyPress')
  void preloadGhosttyModule()
  const place = opts.place ?? lastTerminalPlace()
  const folder = parseAbsolutePath(place.folder)
  if (!folder) return { ok: false, reason: t('runs.folderHint') }
  trace.mark('ipcStart')
  const ipcStart = trace.marks.ipcStart ?? 0
  const result = await window.classify.runs
    .openTerminal({ location: place.location, folder })
    .catch(() => ({ ok: false as const, reason: t('runs.openTerminalFailed') }))
  trace.mark('ipcReturn')
  if (!result.ok) return result
  trace.set('shellDone', ipcStart + result.shellMs)
  rememberTerminalPlace({ location: place.location, folder })
  sessionOpened(result.terminal.key)
  bindTerminalOpen(result.terminal.key, trace)
  openSessionInPane(result.terminal.key, { intoPaneId: opts.intoPaneId })
  return { ok: true, key: result.terminal.key }
}
