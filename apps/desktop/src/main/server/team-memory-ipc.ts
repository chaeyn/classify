import type { IpcMain } from 'electron'
import {
  parseTeamMemoryChange,
  parseTeamMemoryTeam,
  TEAM_MEMORY_CHANNELS,
  type TeamMemoryApi,
  type TeamMemoryResult,
} from '../../shared/teamMemory'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

function invalid(what: string): TeamMemoryResult<never> {
  return { ok: false, code: 'failed', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerTeamMemoryIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: TeamMemoryApi
}): () => void {
  ipc.handle(TEAM_MEMORY_CHANNELS.read, (event, team: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const id = parseTeamMemoryTeam(team)
    return id === null ? invalid('team') : service.read(id)
  })
  ipc.handle(TEAM_MEMORY_CHANNELS.change, (event, team: unknown, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const id = parseTeamMemoryTeam(team)
    const change = parseTeamMemoryChange(raw)
    if (id === null || change === null) return invalid('team memory change')
    return service.change(id, change)
  })
  return () => {
    for (const channel of Object.values(TEAM_MEMORY_CHANNELS)) ipc.removeHandler(channel)
  }
}
