import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { MethodName, Params, Result } from '@chaeyn/classify-protocol'
import { WebSocket, type RawData } from 'ws'
import type {
  WorkerTerminalAttachInput,
  WorkerTerminalAttachResult,
  WorkerTerminalMode,
  WorkerTerminalStatus,
} from '../../shared/jobs'
import { TerminalStateClient } from './terminal-state'

const SCROLL_MAX_LINES = 500

const MIN_SIZE = 2
const MAX_SIZE = 500
const SOCKET_OPEN = 1

export type WorkerTerminalSink = {
  data(chunk: string): void
  status(status: WorkerTerminalStatus): void
}

type ServerWorkerTerminalsDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  hasFeature?(method: string): boolean
  serverUrl(): string | null
  headers?: (url: string) => Record<string, string> | undefined
  canOpen(target: {
    agentId: string
    workerId: string
  }): { ok: true } | { ok: false; error: string }
  newId?: () => string
  log?: (message: string) => void
}

export type ServerWorkerTerminals = {
  attach(
    input: WorkerTerminalAttachInput,
    sink: WorkerTerminalSink,
  ): Promise<WorkerTerminalAttachResult>
  input(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  scroll(sessionId: string, lines: number): void
  detach(sessionId: string): void
  detachAll(): void
}

type Session = {
  readonly socket: WebSocket
  readonly mode: WorkerTerminalMode
  readonly decoder: StringDecoder
  readonly state: TerminalStateClient | null
}

function clampSize(value: number): number {
  const rounded = Math.trunc(value)
  if (!Number.isFinite(rounded)) return 80
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, rounded))
}

function terminalWsUrl(base: string, path: string): string {
  const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
  return new URL(path, wsBase).toString()
}

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function openSocket(
  url: string,
  headers: Record<string, string> | undefined,
  onBinary: (chunk: Buffer) => void,
): Promise<{ ok: true; socket: WebSocket } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers })
    let settled = false
    const finish = (
      result: { ok: true; socket: WebSocket } | { ok: false; error: string },
    ): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    socket.on('message', (data, isBinary) => {
      if (isBinary) onBinary(bytesOf(data))
    })
    socket.once('open', () => finish({ ok: true, socket }))
    socket.once('unexpected-response', (_request, response) => {
      response.resume()
      socket.terminate()
      finish({
        ok: false,
        error: `Terminal connection refused (${String(response.statusCode ?? 0)}).`,
      })
    })
    socket.once('error', (error) => {
      socket.terminate()
      finish({ ok: false, error: error.message || 'Could not open Worker terminal.' })
    })
    socket.once('close', (code, reason) => {
      const text = Buffer.from(reason).toString('utf8')
      finish({ ok: false, error: text || `Terminal closed (${String(code)}).` })
    })
  })
}

export function createServerWorkerTerminals(
  deps: ServerWorkerTerminalsDeps,
): ServerWorkerTerminals {
  const newId = deps.newId ?? randomUUID
  const sessions = new Map<string, Session>()

  const sendResize = (socket: WebSocket, cols: number, rows: number) => {
    if (socket.readyState !== SOCKET_OPEN) return
    socket.send(JSON.stringify({ type: 'resize', cols: clampSize(cols), rows: clampSize(rows) }))
  }

  return {
    async attach(input, sink) {
      if (!input.execId) {
        const allowed = deps.canOpen({ agentId: input.agentId, workerId: input.workerId })
        if (!allowed.ok) return allowed
      }
      const base = deps.serverUrl()
      if (!base) {
        deps.log?.(
          `worker terminal attach for ${input.workerId} failed: Classify Server is not paired.`,
        )
        return { ok: false, error: 'Classify Server is not paired.' }
      }
      const useState = deps.hasFeature?.('terminal.openState') ?? false
      const target = input.execId
        ? ({ kind: 'exec', id: input.execId } as const)
        : ({ kind: 'worker', id: input.workerId } as const)
      let opened: Result<'terminal.open' | 'terminal.openState'>
      try {
        opened = useState
          ? await deps.call('terminal.openState', { target, mode: input.mode })
          : await deps.call('terminal.open', { target, mode: input.mode })
      } catch (error) {
        const message = errorText(error)
        deps.log?.(`worker terminal attach for ${input.workerId} failed: ${message}`)
        return { ok: false, error: message }
      }
      const wsUrl = terminalWsUrl(base, opened.path)
      const decoder = new StringDecoder('utf8')
      let ready = false
      let socket: WebSocket | null = null
      const early: string[] = []
      const earlyFrames: Uint8Array[] = []
      const state = useState
        ? new TerminalStateClient(
            {
              send: (bytes) => {
                if (socket?.readyState === SOCKET_OPEN) {
                  socket.send(Buffer.from(bytes), { binary: true })
                }
              },
              write: (vt) => {
                if (ready) sink.data(vt)
                else early.push(vt)
              },
              error: (message) => {
                deps.log?.(`worker terminal ${input.workerId} state: ${message}`)
              },
            },
            input.cols,
            input.rows,
          )
        : null
      let connected: { ok: true; socket: WebSocket } | { ok: false; error: string }
      try {
        connected = await openSocket(wsUrl, deps.headers?.(base), (bytes) => {
          if (state) {
            if (ready) state.receive(bytes)
            else earlyFrames.push(bytes)
            return
          }
          const text = decoder.write(bytes)
          if (!text) return
          if (ready) sink.data(text)
          else early.push(text)
        })
      } catch (error) {
        connected = { ok: false, error: errorText(error) }
      }
      if (!connected.ok) {
        deps.log?.(`worker terminal attach for ${input.workerId} failed: ${connected.error}`)
        return connected
      }
      const sessionId = newId()
      socket = connected.socket
      sessions.set(sessionId, { socket, mode: input.mode, decoder, state })
      ready = true
      for (const frame of earlyFrames) state?.receive(frame)
      for (const chunk of early) sink.data(chunk)
      socket.on('error', (error) => {
        deps.log?.(`worker terminal ${sessionId} error: ${error.message}`)
      })
      socket.on('close', () => {
        if (!sessions.delete(sessionId)) return
        const tail = decoder.end()
        if (tail) sink.data(tail)
        sink.status('disconnected')
      })
      sendResize(socket, input.cols, input.rows)
      return { ok: true, sessionId, mode: input.mode }
    },
    input(sessionId, data) {
      const session = sessions.get(sessionId)
      if (!session || session.mode !== 'control' || session.socket.readyState !== SOCKET_OPEN)
        return
      if (!data) return
      if (session.state) {
        session.state.input(data)
        return
      }
      session.socket.send(Buffer.from(data, 'utf8'), { binary: true })
    },
    resize(sessionId, cols, rows) {
      const session = sessions.get(sessionId)
      if (!session) return
      sendResize(session.socket, cols, rows)
    },
    scroll(sessionId, lines) {
      const session = sessions.get(sessionId)
      if (!session || session.socket.readyState !== SOCKET_OPEN) return
      const capped = Math.max(-SCROLL_MAX_LINES, Math.min(SCROLL_MAX_LINES, Math.trunc(lines)))
      if (capped === 0) return
      session.socket.send(JSON.stringify({ type: 'scroll', lines: capped }))
    },
    detach(sessionId) {
      const session = sessions.get(sessionId)
      if (!session) return
      sessions.delete(sessionId)
      session.socket.close()
    },
    detachAll() {
      for (const [sessionId, session] of [...sessions]) {
        sessions.delete(sessionId)
        session.socket.close()
      }
    },
  }
}
