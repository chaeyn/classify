import { parseSessionKey } from '../../shared/runs'

export const CLOSED_TAB_LIMIT = 20

type ClosedTabKind = 'terminal' | 'artifact' | 'browser'

export type ClosedTab = {
  readonly kind: ClosedTabKind
  readonly ref: string | null
  readonly groupId: string
  readonly index: number
  readonly folder: string | null
  readonly location: string | null
}

type ClosedPaneSource = {
  readonly id: string
  readonly kind: string
  readonly ref: string | null
}

type ClosedTabGroup = {
  readonly id: string
  readonly tabs: readonly { readonly id: string }[]
}

type TerminalPlace = { readonly location: string; readonly folder: string }

const stack: ClosedTab[] = []
const terminalPlaces = new Map<string, TerminalPlace>()

export function noteTerminalPlace(sessionKey: string, place: TerminalPlace): void {
  if (!sessionKey || !place.folder) return
  terminalPlaces.set(sessionKey, { location: place.location, folder: place.folder })
}

export function rememberClosedTab(tab: ClosedTab): void {
  stack.unshift(tab)
  if (stack.length > CLOSED_TAB_LIMIT) stack.length = CLOSED_TAB_LIMIT
}

export function takeClosedTab(): ClosedTab | null {
  return stack.shift() ?? null
}

export function hasClosedTab(): boolean {
  return stack.length > 0
}

export function closedTabStack(): readonly ClosedTab[] {
  return stack
}

export function resetClosedTabs(): void {
  stack.length = 0
  terminalPlaces.clear()
}

function isClosedKind(kind: string): kind is ClosedTabKind {
  return kind === 'terminal' || kind === 'artifact' || kind === 'browser'
}

export function recordClosedPane(pane: ClosedPaneSource, group: ClosedTabGroup | null): void {
  if (!group || !isClosedKind(pane.kind)) return
  if (pane.kind === 'terminal' && !pane.ref) return
  const index = group.tabs.findIndex((tab) => tab.id === pane.id)
  if (index < 0) return
  const place = pane.kind === 'terminal' && pane.ref ? terminalPlaces.get(pane.ref) : undefined
  const parsed = pane.kind === 'terminal' && pane.ref ? parseSessionKey(pane.ref) : null
  rememberClosedTab({
    kind: pane.kind,
    ref: pane.ref,
    groupId: group.id,
    index,
    folder: place?.folder ?? null,
    location: place?.location ?? parsed?.location ?? null,
  })
}
