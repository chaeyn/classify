import { backoffDelay } from '../connection/backoff'
import { discordPresenceAvailable } from './application'
import { DISCORD_UPDATE_INTERVAL_MS, presenceActivity, setActivityCommand } from './activity'
import {
  createFrameDecoder,
  encodeFrame,
  OP_CLOSE,
  OP_FRAME,
  OP_HANDSHAKE,
  OP_PING,
  OP_PONG,
  type IpcFrame,
} from './frame'

export const HANDSHAKE_TIMEOUT_MS = 5_000

export type IpcSocket = {
  write(data: Buffer): void
  end(): void
  destroy(): void
  on(event: 'data', listener: (chunk: Buffer) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'close', listener: () => void): void
}

type TimerHandle = { cancel(): void }

type DiscordClientDeps = {
  applicationId: string
  paths: readonly string[]
  connect: (path: string) => Promise<IpcSocket>
  pid: number
  openedAt: number
  now: () => number
  schedule: (fn: () => void, ms: number) => TimerHandle
  random?: () => number
  log?: (message: string) => void
}

export type DiscordClient = {
  setEnabled(enabled: boolean): void
  setWorking(working: boolean): void
  stop(): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function connectFirst(
  paths: readonly string[],
  connect: (path: string) => Promise<IpcSocket>,
): Promise<IpcSocket | null> {
  if (paths.length === 0) return null
  return new Promise((resolve) => {
    let pending = paths.length
    let settled = false
    const finish = (socket: IpcSocket | null) => {
      if (settled) {
        socket?.destroy()
        return
      }
      settled = true
      resolve(socket)
    }
    for (const ipcPath of paths) {
      void Promise.resolve()
        .then(() => connect(ipcPath))
        .then(
          (socket) => finish(socket),
          () => {
            pending -= 1
            if (!settled && pending === 0) finish(null)
          },
        )
    }
  })
}

export function createDiscordClient(deps: DiscordClientDeps): DiscordClient {
  const random = deps.random ?? Math.random
  const log = deps.log ?? (() => undefined)
  const active = discordPresenceAvailable(deps.applicationId)
  let enabled = false
  let working = false
  let stopped = false
  let connecting = false
  let ready = false
  let socket: IpcSocket | null = null
  let generation = 0
  let attempt = 0
  let nonce = 0
  let lastSentAt = 0
  let shown: 'idle' | 'working' | null = null
  let loggedOffline = false
  let retryTimer: TimerHandle | null = null
  let updateTimer: TimerHandle | null = null
  let handshakeTimer: TimerHandle | null = null

  function nextNonce(): string {
    nonce += 1
    return `classify-${nonce}`
  }

  function cancelUpdate(): void {
    updateTimer?.cancel()
    updateTimer = null
  }

  function dropSocket(): void {
    handshakeTimer?.cancel()
    handshakeTimer = null
    ready = false
    const current = socket
    socket = null
    current?.destroy()
  }

  function scheduleRetry(): void {
    if (stopped || !enabled || socket || connecting || retryTimer) return
    const delay = backoffDelay(attempt, random)
    attempt += 1
    if (!loggedOffline) {
      loggedOffline = true
      log('Discord is not available; retrying')
    }
    retryTimer = deps.schedule(() => {
      retryTimer = null
      void connect()
    }, delay)
  }

  function fail(reason: string): void {
    if (stopped) return
    log(reason)
    dropSocket()
    shown = null
    lastSentAt = 0
    cancelUpdate()
    if (enabled) scheduleRetry()
  }

  function writeActivity(
    activity: ReturnType<typeof presenceActivity> | null,
    target: IpcSocket,
  ): void {
    target.write(
      encodeFrame(OP_FRAME, setActivityCommand({ pid: deps.pid, nonce: nextNonce(), activity })),
    )
  }

  function publish(): void {
    if (stopped || !enabled) return
    if (!ready || !socket) {
      void connect()
      return
    }
    const key = working ? 'working' : 'idle'
    if (shown === key) {
      cancelUpdate()
      return
    }
    const wait = DISCORD_UPDATE_INTERVAL_MS - (deps.now() - lastSentAt)
    if (shown !== null && lastSentAt !== 0 && wait > 0) {
      if (!updateTimer) {
        updateTimer = deps.schedule(() => {
          updateTimer = null
          publish()
        }, wait)
      }
      return
    }
    cancelUpdate()
    writeActivity(presenceActivity({ working, startedAt: deps.openedAt }), socket)
    lastSentAt = deps.now()
    shown = key
  }

  function handleFrame(opened: IpcSocket, frame: IpcFrame): void {
    if (frame.op === OP_PING) {
      opened.write(encodeFrame(OP_PONG, frame.payload ?? {}))
      return
    }
    if (frame.op === OP_CLOSE) {
      fail('Discord closed the socket')
      return
    }
    if (frame.op !== OP_FRAME && frame.op !== OP_HANDSHAKE) return
    if (!isRecord(frame.payload) || frame.payload.evt !== 'READY') return
    if (ready) return
    ready = true
    attempt = 0
    handshakeTimer?.cancel()
    handshakeTimer = null
    if (loggedOffline) log('Discord connected')
    loggedOffline = false
    publish()
  }

  function attach(opened: IpcSocket): void {
    socket = opened
    ready = false
    const decode = createFrameDecoder()
    opened.on('data', (chunk) => {
      if (socket !== opened) return
      let frames: IpcFrame[]
      try {
        frames = decode(chunk)
      } catch {
        fail('Discord frame')
        return
      }
      for (const frame of frames) {
        if (socket !== opened) return
        handleFrame(opened, frame)
      }
    })
    opened.on('error', () => {
      if (socket === opened) fail('Discord socket closed')
    })
    opened.on('close', () => {
      if (socket === opened) fail('Discord socket closed')
    })
    opened.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: deps.applicationId.trim() }))
    if (ready) return
    handshakeTimer = deps.schedule(() => {
      if (socket === opened && !ready) fail('Discord handshake timed out')
    }, HANDSHAKE_TIMEOUT_MS)
  }

  async function connect(): Promise<void> {
    if (stopped || !enabled || !active || socket || connecting) return
    connecting = true
    const mine = generation
    let opened: IpcSocket | null = null
    try {
      opened = await connectFirst(deps.paths, deps.connect)
    } catch {
      opened = null
    }
    if (mine !== generation || stopped || !enabled) {
      connecting = false
      opened?.destroy()
      return
    }
    connecting = false
    if (!opened) {
      scheduleRetry()
      return
    }
    try {
      attach(opened)
    } catch {
      fail('Discord handshake failed')
    }
  }

  function sendClear(): void {
    cancelUpdate()
    retryTimer?.cancel()
    retryTimer = null
    generation += 1
    const current = socket
    const wasShown = shown
    shown = null
    lastSentAt = 0
    ready = false
    socket = null
    connecting = false
    handshakeTimer?.cancel()
    handshakeTimer = null
    if (!current) return
    if (wasShown === null) {
      current.destroy()
      return
    }
    try {
      writeActivity(null, current)
      current.end()
    } catch {
      current.destroy()
    }
  }

  return {
    setEnabled(next) {
      if (stopped || !active) return
      if (enabled === next) return
      enabled = next
      if (next) publish()
      else sendClear()
    },
    setWorking(next) {
      if (working === next) return
      working = next
      if (enabled) publish()
    },
    stop() {
      if (stopped) return
      stopped = true
      enabled = false
      sendClear()
    },
  }
}
