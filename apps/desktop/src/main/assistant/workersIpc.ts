import type { IpcMain } from 'electron'
import {
  WORKERS_CHANNELS,
  type WorkerTerminalAttachInput,
  type WorkersSnapshot,
  type WorkersStartInput,
} from '../../shared/jobs'
import type { ServerWorkers } from '../server/workers'

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
}

function parseWorkersList(raw: unknown): {
  agentId: string
  sessionKey?: string
  teamId?: string
  memberIds?: string[]
} | null {
  const value = record(raw)
  if (!value || typeof value.agentId !== 'string' || value.agentId === '') return null
  if (value.sessionKey !== undefined && typeof value.sessionKey !== 'string') return null
  if (value.teamId !== undefined && typeof value.teamId !== 'string') return null
  if (
    value.memberIds !== undefined &&
    (!Array.isArray(value.memberIds) ||
      value.memberIds.some((id) => typeof id !== 'string' || id === ''))
  ) {
    return null
  }
  return {
    agentId: value.agentId,
    ...(typeof value.sessionKey === 'string' && value.sessionKey !== ''
      ? { sessionKey: value.sessionKey }
      : {}),
    ...(typeof value.teamId === 'string' && value.teamId !== '' ? { teamId: value.teamId } : {}),
    ...(Array.isArray(value.memberIds) && value.memberIds.length > 0
      ? { memberIds: value.memberIds as string[] }
      : {}),
  }
}

function parseWorkerTarget(raw: unknown): { agentId: string; workerId: string } | null {
  const value = record(raw)
  if (!value || typeof value.agentId !== 'string' || value.agentId === '') return null
  if (typeof value.workerId !== 'string' || value.workerId === '') return null
  return { agentId: value.agentId, workerId: value.workerId }
}

function parseExecTarget(
  value: Record<string, unknown>,
): { agentId: string; workerId: string; execId: string } | null {
  if (typeof value.execId !== 'string' || value.execId === '') return null
  const agentId = typeof value.agentId === 'string' ? value.agentId : ''
  return { agentId, workerId: value.execId, execId: value.execId }
}

function parseWorkerStart(raw: unknown): WorkersStartInput | null {
  const value = record(raw)
  if (!value) return null
  if (typeof value.agentId !== 'string' || value.agentId === '') return null
  if (typeof value.prompt !== 'string' || value.prompt.trim() === '') return null
  if (typeof value.engine !== 'string' || value.engine.trim() === '') return null
  if (value.title !== undefined && typeof value.title !== 'string') return null
  if (value.device !== undefined && typeof value.device !== 'string') return null
  if (value.folder !== undefined && typeof value.folder !== 'string') return null
  if (value.account !== undefined && typeof value.account !== 'string') return null
  if (value.model !== undefined && (typeof value.model !== 'string' || value.model.trim() === '')) {
    return null
  }
  if (value.withoutPstack !== undefined && typeof value.withoutPstack !== 'boolean') return null
  return {
    agentId: value.agentId,
    prompt: value.prompt,
    engine: value.engine,
    ...(value.title !== undefined ? { title: value.title } : {}),
    ...(value.device !== undefined ? { device: value.device } : {}),
    ...(value.folder !== undefined ? { folder: value.folder } : {}),
    ...(value.account !== undefined ? { account: value.account } : {}),
    ...(typeof value.model === 'string' ? { model: value.model } : {}),
    ...(value.withoutPstack !== undefined ? { withoutPstack: value.withoutPstack } : {}),
  }
}

function parseTerminalAttach(raw: unknown): WorkerTerminalAttachInput | null {
  const value = record(raw)
  if (!value) return null
  const target = parseExecTarget(value) ?? parseWorkerTarget(value)
  if (!target) return null
  if (value.mode !== 'watch' && value.mode !== 'control') return null
  if (typeof value.cols !== 'number' || typeof value.rows !== 'number') return null
  return { ...target, mode: value.mode, cols: value.cols, rows: value.rows }
}

export function registerWorkersIpc(ipc: Pick<IpcMain, 'handle' | 'on'>, workers: ServerWorkers) {
  const watches = new Map<string, () => void>()
  const terminalOwners = new Map<number, Set<string>>()

  const trackTerminal = (webContentsId: number, sessionId: string) => {
    const set = terminalOwners.get(webContentsId) ?? new Set<string>()
    set.add(sessionId)
    terminalOwners.set(webContentsId, set)
  }

  const untrackTerminal = (sessionId: string) => {
    for (const [owner, set] of terminalOwners) {
      if (set.delete(sessionId) && set.size === 0) terminalOwners.delete(owner)
    }
  }

  ipc.handle(WORKERS_CHANNELS.list, (_event, raw: unknown) => {
    const input = parseWorkersList(raw)
    if (input) {
      return workers.snapshot({
        agentId: input.agentId,
        sessionKey: input.sessionKey ?? null,
        teamId: input.teamId ?? null,
        ...(input.memberIds ? { memberIds: input.memberIds } : {}),
      })
    }
    return {
      agentId: '',
      sessionKey: null,
      workers: [],
      gaps: [],
      fetchedAt: Date.now(),
      error: 'Select an agent to view workers.',
    }
  })
  ipc.handle(WORKERS_CHANNELS.watch, (event, raw: unknown) => {
    const input = parseWorkersList(raw)
    const watchId = (raw as { watchId?: unknown } | null)?.watchId
    if (!input || typeof watchId !== 'string' || watchId === '') {
      return { ok: false as const, error: 'Invalid workers watch request' }
    }
    const webContents = event.sender
    const key = `${String(webContents.id)}:${watchId}`
    watches.get(key)?.()
    let stopped = false
    let lastSent: string | null = null
    const send = (snapshot: WorkersSnapshot) => {
      if (stopped || webContents.isDestroyed()) return
      const content = JSON.stringify({ ...snapshot, fetchedAt: 0 })
      if (content === lastSent) return
      lastSent = content
      webContents.send(WORKERS_CHANNELS.watchPush, { watchId, snapshot })
    }
    const unwatch = workers.watch(
      {
        agentId: input.agentId,
        sessionKey: input.sessionKey ?? null,
        teamId: input.teamId ?? null,
        ...(input.memberIds ? { memberIds: input.memberIds } : {}),
      },
      send,
    )
    let onDestroyed: () => void = () => undefined
    const stop = () => {
      if (stopped) return
      stopped = true
      unwatch()
      watches.delete(key)
      if (!webContents.isDestroyed()) webContents.removeListener('destroyed', onDestroyed)
    }
    onDestroyed = () => stop()
    watches.set(key, stop)
    webContents.once('destroyed', onDestroyed)
    return { ok: true as const }
  })
  ipc.on(WORKERS_CHANNELS.watchStop, (event, watchId: unknown) => {
    watches.get(`${String(event.sender.id)}:${String(watchId)}`)?.()
  })
  ipc.handle(WORKERS_CHANNELS.dismiss, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    return target ? workers.dismiss(target) : { ok: false as const, error: 'Invalid dismiss' }
  })
  ipc.handle(WORKERS_CHANNELS.steer, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    const text = (raw as { text?: unknown } | null)?.text
    if (!target || typeof text !== 'string') return { ok: false as const, error: 'Invalid steer' }
    return workers.steer({ ...target, text })
  })
  ipc.handle(WORKERS_CHANNELS.stop, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    return target ? workers.stop(target) : { ok: false as const, error: 'Invalid stop' }
  })
  ipc.handle(WORKERS_CHANNELS.rerun, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    return target ? workers.rerun(target) : { ok: false as const, error: 'Invalid rerun' }
  })
  ipc.handle(WORKERS_CHANNELS.switchAccount, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    const account = (raw as { account?: unknown } | null)?.account
    if (!target || typeof account !== 'string' || account === '') {
      return { ok: false as const, error: 'Invalid account switch' }
    }
    return workers.switchAccount({ ...target, account })
  })
  ipc.handle(WORKERS_CHANNELS.takeControl, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    return target
      ? workers.takeControl(target)
      : { ok: false as const, error: 'Invalid take control' }
  })
  ipc.handle(WORKERS_CHANNELS.release, (_event, raw: unknown) => {
    const target = parseWorkerTarget(raw)
    return target ? workers.release(target) : { ok: false as const, error: 'Invalid release' }
  })
  ipc.handle(WORKERS_CHANNELS.skipExec, (_event, raw: unknown) =>
    typeof raw === 'string' && raw !== ''
      ? workers.skipExec(raw)
      : { ok: false as const, error: 'Invalid skip' },
  )
  ipc.handle(WORKERS_CHANNELS.start, (_event, raw: unknown) => {
    const input = parseWorkerStart(raw)
    return input ? workers.start(input) : { ok: false as const, error: 'Invalid worker start' }
  })
  ipc.handle(WORKERS_CHANNELS.startOptions, () => workers.startOptions())
  ipc.handle(WORKERS_CHANNELS.startModels, () => workers.startModels())
  ipc.handle(WORKERS_CHANNELS.dshInstall, () => workers.dshInstall())
  ipc.handle(WORKERS_CHANNELS.terminalAttach, async (event, raw: unknown) => {
    const input = parseTerminalAttach(raw)
    if (!input) return { ok: false as const, error: 'Invalid terminal request' }
    const webContents = event.sender
    let sessionId: string | null = null
    const bufferedData: string[] = []
    const bufferedStatus: ('connected' | 'disconnected')[] = []
    const result = await workers.terminalAttach(input, {
      data(data) {
        if (webContents.isDestroyed()) return
        if (sessionId === null) bufferedData.push(data)
        else webContents.send(WORKERS_CHANNELS.terminalData, { sessionId, data })
      },
      status(status) {
        if (sessionId !== null) untrackTerminal(sessionId)
        if (webContents.isDestroyed()) return
        if (sessionId === null) bufferedStatus.push(status)
        else webContents.send(WORKERS_CHANNELS.terminalStatus, { sessionId, status })
      },
    })
    if (!result.ok) return result
    sessionId = result.sessionId
    if (webContents.isDestroyed()) {
      workers.terminalDetach(sessionId)
      return { ok: false as const, error: 'Window closed.' }
    }
    const hadOwner = terminalOwners.has(webContents.id)
    trackTerminal(webContents.id, sessionId)
    if (!hadOwner) {
      webContents.once('destroyed', () => {
        const owned = terminalOwners.get(webContents.id)
        if (!owned) return
        terminalOwners.delete(webContents.id)
        for (const id of owned) workers.terminalDetach(id)
      })
    }
    for (const data of bufferedData) {
      webContents.send(WORKERS_CHANNELS.terminalData, { sessionId, data })
    }
    for (const status of bufferedStatus) {
      untrackTerminal(sessionId)
      webContents.send(WORKERS_CHANNELS.terminalStatus, { sessionId, status })
    }
    return result
  })
  ipc.on(WORKERS_CHANNELS.terminalInput, (_event, raw: unknown) => {
    const value = record(raw)
    if (!value || typeof value.sessionId !== 'string' || typeof value.data !== 'string') return
    workers.terminalInput(value.sessionId, value.data)
  })
  ipc.on(WORKERS_CHANNELS.terminalResize, (_event, raw: unknown) => {
    const value = record(raw)
    if (
      !value ||
      typeof value.sessionId !== 'string' ||
      typeof value.cols !== 'number' ||
      typeof value.rows !== 'number'
    ) {
      return
    }
    workers.terminalResize(value.sessionId, value.cols, value.rows)
  })
  ipc.on(WORKERS_CHANNELS.terminalScroll, (_event, raw: unknown) => {
    const value = record(raw)
    if (!value || typeof value.sessionId !== 'string' || typeof value.lines !== 'number') return
    workers.terminalScroll?.(value.sessionId, value.lines)
  })
  ipc.on(WORKERS_CHANNELS.terminalDetach, (_event, raw: unknown) => {
    if (typeof raw !== 'string' || raw === '') return
    untrackTerminal(raw)
    workers.terminalDetach(raw)
  })
}
