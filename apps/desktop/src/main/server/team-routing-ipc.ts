import type { IpcMain } from 'electron'
import {
  parseTeamRoutingChange,
  parseTeamRoutingTeam,
  TEAM_ROUTING_CHANNELS,
  type TeamRoutingApi,
  type TeamRoutingResult,
} from '../../shared/teamRoutingAdmin'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

function invalid(what: string): TeamRoutingResult<never> {
  return { ok: false, code: 'failed', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerTeamRoutingIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: TeamRoutingApi
}): () => void {
  ipc.handle(TEAM_ROUTING_CHANNELS.read, (event, team: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const id = parseTeamRoutingTeam(team)
    return id === null ? invalid('team') : service.read(id)
  })
  ipc.handle(TEAM_ROUTING_CHANNELS.change, (event, team: unknown, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const id = parseTeamRoutingTeam(team)
    const change = parseTeamRoutingChange(raw)
    if (id === null || change === null) return invalid('team routing change')
    return service.change(id, change)
  })
  return () => {
    for (const channel of Object.values(TEAM_ROUTING_CHANNELS)) ipc.removeHandler(channel)
  }
}
