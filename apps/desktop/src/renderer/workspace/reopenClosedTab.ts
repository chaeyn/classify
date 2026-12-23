import {
  LOCAL_LOCATION,
  parseAbsolutePath,
  parseLocationId,
  parseSessionKey,
} from '../../shared/runs'
import { rememberClosedTab, takeClosedTab, type ClosedTab } from './closedTabs'
import { createPane, findPane } from './splitTree'
import { closeWorkspacePane, getWorkspaceState, placeRestoredTab } from './workspaceStore'

type TerminalLife = 'alive' | 'ended' | 'unknown'

type ReopenTerminalPlace = {
  readonly location: string
  readonly folder: string
}

type ReopenClosedTabOptions = {
  terminalAlive?: (ref: string) => TerminalLife | Promise<TerminalLife>
  openTerminal?: (place: ReopenTerminalPlace, intoPaneId: string) => Promise<boolean>
}

function placeOf(tab: ClosedTab): ReopenTerminalPlace {
  return {
    location: parseLocationId(tab.location) ?? LOCAL_LOCATION,
    folder: parseAbsolutePath(tab.folder) ?? '~',
  }
}

async function defaultTerminalLife(ref: string): Promise<TerminalLife> {
  if (typeof window === 'undefined' || !window.classify?.runs?.list) return 'unknown'
  try {
    const listing = await window.classify.runs.list()
    const parsed = parseSessionKey(ref)
    if (!parsed) return 'ended'
    const location = listing.locations.find((entry) => entry.id === parsed.location)
    if (location?.problem || location?.terminalsUnread) return 'alive'
    return listing.terminals.some((terminal) => terminal.key === ref) ? 'alive' : 'ended'
  } catch {
    return 'unknown'
  }
}

async function defaultOpenTerminal(
  place: ReopenTerminalPlace,
  intoPaneId: string,
): Promise<boolean> {
  const { openNewTerminal } = await import('../runs/newTerminal')
  const location = parseLocationId(place.location) ?? LOCAL_LOCATION
  const folder = parseAbsolutePath(place.folder) ?? '~'
  const result = await openNewTerminal({ place: { location, folder }, intoPaneId })
  return result.ok
}

function restore(tab: ClosedTab): string {
  const pane = createPane(tab.kind, tab.ref)
  return placeRestoredTab(pane, { groupId: tab.groupId, index: tab.index })
}

async function reopenEndedTerminal(
  tab: ClosedTab,
  openTerminal: NonNullable<ReopenClosedTabOptions['openTerminal']>,
): Promise<string | null> {
  const placeholder = createPane('terminal', null)
  const id = placeRestoredTab(placeholder, { groupId: tab.groupId, index: tab.index })
  let opened = false
  try {
    opened = await openTerminal(placeOf(tab), id)
  } catch {
    opened = false
  }
  if (opened) return id
  if (findPane(getWorkspaceState().tree, id)) closeWorkspacePane(id)
  rememberClosedTab(tab)
  return null
}

export async function reopenClosedTab(
  options: ReopenClosedTabOptions = {},
): Promise<string | null> {
  const tab = takeClosedTab()
  if (!tab) return null
  const life =
    tab.kind === 'terminal' && tab.ref
      ? await (options.terminalAlive ?? defaultTerminalLife)(tab.ref)
      : 'alive'
  if (tab.kind === 'terminal' && life === 'ended') {
    return reopenEndedTerminal(tab, options.openTerminal ?? defaultOpenTerminal)
  }
  return restore(tab)
}
