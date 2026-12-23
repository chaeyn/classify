import type { IpcMain } from 'electron'
import { engineName, type EventFrame, type Result } from '@chaeyn/classify-protocol'
import {
  USAGE_CHANNEL,
  USAGE_EVENT_CHANNEL,
  USAGE_TOKENS_CHANNEL,
  type TokenUsageResult,
  type UsageListResult,
} from '../shared/usage'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type UsageIpcDeps = {
  ipc: IpcMainLike
  getWindow: () => {
    isDestroyed(): boolean
    webContents: { send?(channel: string, ...args: unknown[]): void }
  } | null
  call: (refresh: boolean) => Promise<Result<'usage.list'>>
  tokens: (since: string) => Promise<Result<'usage.tokens'>>
  onEvent?: (listener: (frame: EventFrame) => void) => () => void
}

const REASON_MAX = 200

function usageReason(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  const cleaned = message
    .replace(/(?:^|\s)(?:[A-Za-z]:)?[/\\][^\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length === 0) return "Couldn't read usage"
  return cleaned.length <= REASON_MAX ? cleaned : `${cleaned.slice(0, REASON_MAX - 1)}…`
}

type ServerUsageList = Result<'usage.list'>

function currentUsageList(list: ServerUsageList) {
  const key = (row: ServerUsageList['agents'][number]) =>
    `${engineName(row.agent)}\u0000${row.device}\u0000${row.account ?? ''}`
  const current = new Set(list.agents.filter((row) => engineName(row.agent) === row.agent).map(key))
  return {
    ...list,
    agents: list.agents
      .filter((row) => engineName(row.agent) === row.agent || !current.has(key(row)))
      .map((row) => ({ ...row, agent: engineName(row.agent) })),
  }
}

function fromAppWindow(getWindow: UsageIpcDeps['getWindow'], sender: unknown): boolean {
  const window = getWindow()
  if (window && !window.isDestroyed() && sender === window.webContents) return true
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerUsageIpc(deps: UsageIpcDeps): () => void {
  deps.ipc.handle(USAGE_CHANNEL, async (event, raw: unknown): Promise<UsageListResult> => {
    if (!fromAppWindow(deps.getWindow, event.sender)) {
      return { ok: false, reason: 'Usage is not available' }
    }
    try {
      const list = currentUsageList(await deps.call(raw === true))
      return { ok: true, list }
    } catch (error) {
      return { ok: false, reason: usageReason(error) }
    }
  })
  deps.ipc.handle(USAGE_TOKENS_CHANNEL, async (event, raw: unknown): Promise<TokenUsageResult> => {
    if (!fromAppWindow(deps.getWindow, event.sender) || typeof raw !== 'string') {
      return { ok: false, reason: 'Usage is not available' }
    }
    try {
      return { ok: true, usage: await deps.tokens(raw) }
    } catch (error) {
      return { ok: false, reason: usageReason(error) }
    }
  })
  const stopEvents = deps.onEvent?.((frame) => {
    if (frame.event !== 'usage') return
    const window = deps.getWindow()
    if (window && !window.isDestroyed())
      window.webContents.send?.(USAGE_EVENT_CHANNEL, currentUsageList(frame.data))
  })
  return () => {
    stopEvents?.()
    deps.ipc.removeHandler(USAGE_CHANNEL)
    deps.ipc.removeHandler(USAGE_TOKENS_CHANNEL)
  }
}
