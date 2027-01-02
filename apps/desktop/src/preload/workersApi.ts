import type { IpcRenderer, IpcRendererEvent } from 'electron'
import {
  WORKERS_CHANNELS,
  type WorkerTerminalAttachInput,
  type WorkerTerminalDataPush,
  type WorkerTerminalStatus,
  type WorkerTerminalStatusPush,
  type WorkersApi,
  type WorkersDismissInput,
  type WorkersListInput,
  type WorkersReleaseInput,
  type WorkersSnapshot,
  type WorkersStartInput,
  type WorkersSteerInput,
  type WorkersStopInput,
  type WorkersSwitchInput,
  type WorkersTakeControlInput,
  type WorkersWatchPush,
} from '../shared/jobs'

let nextWatch = 0

export function createWorkersApi(
  ipcRenderer: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener' | 'send'>,
): WorkersApi {
  const dataListeners = new Map<string, Set<(data: string) => void>>()
  const statusListeners = new Map<string, Set<(status: WorkerTerminalStatus) => void>>()
  const pendingData = new Map<string, string[]>()
  const pendingStatus = new Map<string, WorkerTerminalStatus[]>()
  const watchers = new Map<string, (snapshot: WorkersSnapshot) => void>()

  ipcRenderer.on(WORKERS_CHANNELS.watchPush, (_event: IpcRendererEvent, push: WorkersWatchPush) => {
    watchers.get(push.watchId)?.(push.snapshot)
  })

  ipcRenderer.on(
    WORKERS_CHANNELS.terminalData,
    (_event: IpcRendererEvent, push: WorkerTerminalDataPush) => {
      const set = dataListeners.get(push.sessionId)
      if (set && set.size > 0) {
        for (const listener of set) listener(push.data)
        return
      }
      const queue = pendingData.get(push.sessionId) ?? []
      queue.push(push.data)
      pendingData.set(push.sessionId, queue)
    },
  )

  ipcRenderer.on(
    WORKERS_CHANNELS.terminalStatus,
    (_event: IpcRendererEvent, push: WorkerTerminalStatusPush) => {
      const set = statusListeners.get(push.sessionId)
      if (set && set.size > 0) {
        for (const listener of set) listener(push.status)
        return
      }
      const queue = pendingStatus.get(push.sessionId) ?? []
      queue.push(push.status)
      pendingStatus.set(push.sessionId, queue)
    },
  )

  return {
    list: (input: WorkersListInput) => ipcRenderer.invoke(WORKERS_CHANNELS.list, input),
    watch: (input: WorkersListInput, callback: (snapshot: WorkersSnapshot) => void) => {
      const watchId = `watch-${String((nextWatch += 1))}`
      watchers.set(watchId, callback)
      void ipcRenderer.invoke(WORKERS_CHANNELS.watch, { ...input, watchId })
      return () => {
        if (!watchers.delete(watchId)) return
        ipcRenderer.send(WORKERS_CHANNELS.watchStop, watchId)
      }
    },
    dismiss: (input: WorkersDismissInput) => ipcRenderer.invoke(WORKERS_CHANNELS.dismiss, input),
    steer: (input: WorkersSteerInput) => ipcRenderer.invoke(WORKERS_CHANNELS.steer, input),
    stop: (input: WorkersStopInput) => ipcRenderer.invoke(WORKERS_CHANNELS.stop, input),
    takeControl: (input: WorkersTakeControlInput) =>
      ipcRenderer.invoke(WORKERS_CHANNELS.takeControl, input),
    release: (input: WorkersReleaseInput) => ipcRenderer.invoke(WORKERS_CHANNELS.release, input),
    rerun: (input: WorkersStopInput) => ipcRenderer.invoke(WORKERS_CHANNELS.rerun, input),
    switchAccount: (input: WorkersSwitchInput) =>
      ipcRenderer.invoke(WORKERS_CHANNELS.switchAccount, input),
    skipExec: (execId: string) => ipcRenderer.invoke(WORKERS_CHANNELS.skipExec, execId),
    start: (input: WorkersStartInput) => ipcRenderer.invoke(WORKERS_CHANNELS.start, input),
    startOptions: () => ipcRenderer.invoke(WORKERS_CHANNELS.startOptions),
    startModels: () => ipcRenderer.invoke(WORKERS_CHANNELS.startModels),
    dshInstall: () => ipcRenderer.invoke(WORKERS_CHANNELS.dshInstall),
    terminalAttach: (input: WorkerTerminalAttachInput) =>
      ipcRenderer.invoke(WORKERS_CHANNELS.terminalAttach, input),
    terminalInput: (sessionId: string, data: string) =>
      ipcRenderer.send(WORKERS_CHANNELS.terminalInput, { sessionId, data }),
    terminalResize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.send(WORKERS_CHANNELS.terminalResize, { sessionId, cols, rows }),
    terminalScroll: (sessionId: string, lines: number) =>
      ipcRenderer.send(WORKERS_CHANNELS.terminalScroll, { sessionId, lines }),
    terminalDetach: (sessionId: string) => {
      pendingData.delete(sessionId)
      pendingStatus.delete(sessionId)
      dataListeners.delete(sessionId)
      statusListeners.delete(sessionId)
      ipcRenderer.send(WORKERS_CHANNELS.terminalDetach, sessionId)
    },
    onTerminalData: (sessionId: string, callback: (data: string) => void) => {
      const set = dataListeners.get(sessionId) ?? new Set()
      set.add(callback)
      dataListeners.set(sessionId, set)
      const queued = pendingData.get(sessionId)
      if (queued) {
        pendingData.delete(sessionId)
        for (const chunk of queued) callback(chunk)
      }
      return () => {
        set.delete(callback)
        if (set.size === 0) dataListeners.delete(sessionId)
      }
    },
    onTerminalStatus: (sessionId: string, callback: (status: WorkerTerminalStatus) => void) => {
      const set = statusListeners.get(sessionId) ?? new Set()
      set.add(callback)
      statusListeners.set(sessionId, set)
      const queued = pendingStatus.get(sessionId)
      if (queued) {
        pendingStatus.delete(sessionId)
        for (const status of queued) callback(status)
      }
      return () => {
        set.delete(callback)
        if (set.size === 0) statusListeners.delete(sessionId)
      }
    },
  }
}
