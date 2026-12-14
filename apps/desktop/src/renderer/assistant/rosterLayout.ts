import { SIDEBAR_WIDTH } from './panelWidths'

const ROSTER_WIDE_MIN = 260

export const ROSTER_MEDIUM_MIN = SIDEBAR_WIDTH.min

export type RosterLayout = 'wide' | 'medium' | 'rail'

export function rosterLayout(width: number, collapsed: boolean): RosterLayout {
  if (collapsed) return 'rail'
  if (width >= ROSTER_WIDE_MIN) return 'wide'
  return 'medium'
}
