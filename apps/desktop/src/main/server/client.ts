import {
  APP_DEVICE_REQUESTS,
  checkPeers,
  ERROR_CODES,
  EVENT_NAMES,
  FeatureMissingError,
  helloSignedText,
  isPrimaryFrame,
  MIN_SERVER_VERSION,
  missingServerText,
  parseJson,
  parsePrimaryFrame,
  parseServerFrame,
  PROTOCOL_VERSION,
  SEND_LATENCY_EVENT,
  SEND_LATENCY_FEATURE,
  supports,
  supportsAppOnlyTerminal,
  type Bot,
  type Conversation,
  type DeviceRequestName,
  type ErrorCode,
  type EventFrame,
  type Features,
  type MethodName,
  type Params,
  type ResponseFrame,
  type Result,
} from '@chaeyn/classify-protocol'
import { readMachineId } from '@chaeyn/classify-runner'
import { WebSocket, type RawData } from 'ws'
import type {
  ClassifyServerMoved,
  ClassifyServerRefusal,
  ClassifyServerStatus,
} from '../../shared/connection'
import { TERMINAL_APP_ONLY_GUIDANCE } from '../../shared/terminal-app'
import { parseWorkerPstackMetadata, type WorkerPstackMetadata } from '../../shared/jobs'
import { backoffDelay } from '../connection/backoff'
import { withSeatConversations } from './roster'

export type ServerRoster = {
  readonly bots: readonly Bot[]
  readonly conversations: readonly Conversation[]
}

export const EMPTY_ROSTER: ServerRoster = { bots: [], conversations: [] }

const CLOSE_REVOKED = 4403

const SILENCE_MS = 60_000

export class ClassifyServerCallError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export type ClassifyServerClientOptions = {
  url: string
  device: string
  sign: (text: string) => string
  headers: () => Record<string, string> | undefined
  onStatus: (status: ClassifyServerStatus) => void
  onRoster: (roster: ServerRoster) => void
  onEvent?: (frame: EventFrame) => void
  onRtt?: (rtt: number | null) => void
  log?: (message: string) => void
  delay?: (attempt: number) => number
  silenceMs?: number
  appVersion?: string
  minServer?: string
  readMachineId?: () => Promise<string | null>
  onAsk?: (name: DeviceRequestName, params: unknown, signal: AbortSignal) => Promise<unknown>
  sendLatency?: boolean
}

export type ClassifyServerClient = {
  status(): ClassifyServerStatus
  roster(): ServerRoster
  rosterReady(): boolean
  call<M extends MethodName>(
    method: M,
    params: Params<M>,
    answered?: (result: Result<M>) => void,
  ): Promise<Result<M>>
  hello(): Result<'hello'> | null
  pstackMetadata(): WorkerPstackMetadata | null
  rtt(): number | null
  wake(): void
  stop(): void
}

type Phase =
  | { kind: 'opening'; socket: WebSocket }
  | { kind: 'hello'; socket: WebSocket }
  | { kind: 'live'; socket: WebSocket }
  | { kind: 'waiting'; retryInMs: number; reason: string; timer: ReturnType<typeof setTimeout> }
  | { kind: 'refused'; code: ClassifyServerRefusal; reason: string }
  | { kind: 'moved'; moved: ClassifyServerMoved }
  | { kind: 'stopped' }

type Pending = {
  method: MethodName
  answer: (frame: ResponseFrame) => void
}

const REFUSALS: Record<ClassifyServerRefusal, string> = {
  unauthorized: 'The server does not know this device. Pair it again.',
  revoked: 'This device was revoked on the server. Pair it again to reconnect.',
  version_mismatch:
    'Classify and the server speak different protocol versions. Update the older one.',
}

export const UNREADABLE_TEXT =
  'Classify Server sent data this version of Classify cannot read. Update Classify to reconnect.'

function isRefusal(code: ErrorCode): code is ClassifyServerRefusal {
  return Object.hasOwn(REFUSALS, code)
}

function textOf(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

export function connectClassifyServer(options: ClassifyServerClientOptions): ClassifyServerClient {
  const delay = options.delay ?? ((attempt: number) => backoffDelay(attempt, Math.random))
  const silenceMs = options.silenceMs ?? SILENCE_MS
  const pending = new Map<number, Pending>()
  const openAsks = new Map<number, AbortController>()
  const bots = new Map<string, Bot>()
  const conversations = new Map<string, Conversation>()
  let phase: Phase = { kind: 'stopped' }
  let attempt = 0
  let nextId = 1
  let lastSeq: number | null = null
  let lastError: string | null = null
  let greeted: Result<'hello'> | null = null
  let lastDataId: string | null | undefined = undefined
  let rosterReady = false
  let serverFeatures: Features = null
  let serverPstack: WorkerPstackMetadata | null = null
  let held: EventFrame[] = []
  let silence: ReturnType<typeof setTimeout> | undefined
  let rtt: number | null = null
  let pingSent: number | null = null
  let rttTimer: ReturnType<typeof setInterval> | undefined

  const stopRtt = () => {
    if (rttTimer !== undefined) clearInterval(rttTimer)
    rttTimer = undefined
    pingSent = null
    if (rtt !== null) {
      rtt = null
      options.onRtt?.(null)
    }
  }

  const startRtt = (socket: WebSocket) => {
    stopRtt()
    const beat = () => {
      if (phase.kind !== 'live' || currentSocket() !== socket) return
      pingSent = Date.now()
      try {
        socket.ping()
      } catch {
        pingSent = null
      }
    }
    beat()
    rttTimer = setInterval(beat, 5_000)
    rttTimer.unref?.()
  }

  const status = (): ClassifyServerStatus => {
    switch (phase.kind) {
      case 'opening':
      case 'hello':
        return { kind: 'connecting' }
      case 'live':
        return serverFeatures === null
          ? { kind: 'connected' }
          : { kind: 'connected', features: serverFeatures }
      case 'waiting':
        return { kind: 'reconnecting', retryInMs: phase.retryInMs, reason: phase.reason }
      case 'refused':
        return { kind: 'refused', code: phase.code, reason: phase.reason }
      case 'moved':
        return { kind: 'moved', moved: phase.moved }
      case 'stopped':
        return { kind: 'off' }
    }
  }

  const abortAsks = () => {
    for (const controller of openAsks.values()) controller.abort()
    openAsks.clear()
  }

  const enter = (next: Phase) => {
    const before = status()
    if (phase.kind === 'live' && next.kind !== 'live') abortAsks()
    phase = next
    const after = status()
    if (after.kind !== 'connected') stopRtt()
    if (JSON.stringify(before) !== JSON.stringify(after)) options.onStatus(after)
  }

  const roster = (): ServerRoster => ({
    bots: [...bots.values()],
    conversations: withSeatConversations([...conversations.values()]),
  })

  const currentSocket = (): WebSocket | null =>
    phase.kind === 'opening' || phase.kind === 'hello' || phase.kind === 'live'
      ? phase.socket
      : null

  const failPending = (message: string) => {
    for (const [id, call] of pending) {
      pending.delete(id)
      call.answer({ id, ok: false, error: { code: 'unavailable', message } })
    }
  }

  const send = (
    socket: WebSocket,
    method: MethodName,
    params: object,
    answer: (frame: ResponseFrame) => void,
  ) => {
    const id = nextId
    nextId += 1
    pending.set(id, { method, answer })
    socket.send(JSON.stringify({ id, method, params }))
  }

  const listen = () => {
    clearTimeout(silence)
    const socket = currentSocket()
    if (!socket) return
    silence = setTimeout(() => {
      if (currentSocket() === socket) drop(socket, 'the server stopped answering')
    }, silenceMs)
  }

  const scheduleReconnect = (reason: string) => {
    clearTimeout(silence)
    const retryInMs = delay(attempt)
    attempt += 1
    const timer = setTimeout(open, retryInMs)
    enter({ kind: 'waiting', retryInMs, reason, timer })
  }

  function drop(socket: WebSocket, reason: string) {
    if (currentSocket() !== socket) return
    held = []
    options.log?.(`connection dropped: ${reason}`)
    scheduleReconnect(reason)
    failPending(reason)
    socket.terminate()
  }

  const refuse = (code: ClassifyServerRefusal) => {
    clearTimeout(silence)
    const socket = currentSocket()
    held = []
    enter({ kind: 'refused', code, reason: REFUSALS[code] })
    failPending(REFUSALS[code])
    socket?.terminate()
  }

  const blockRelease = (text: string) => {
    clearTimeout(silence)
    const socket = currentSocket()
    held = []
    enter({ kind: 'refused', code: 'version_mismatch', reason: text })
    failPending(text)
    socket?.terminate()
  }

  const movedAway = (moved: ClassifyServerMoved) => {
    clearTimeout(silence)
    const socket = currentSocket()
    held = []
    enter({ kind: 'moved', moved })
    failPending(`Classify moved to ${moved.name}`)
    socket?.terminate()
  }

  const replaceRoster = (result: Result<'bot.list'>) => {
    bots.clear()
    conversations.clear()
    for (const bot of result.bots) bots.set(bot.id, bot)
    for (const conversation of result.conversations)
      conversations.set(conversation.id, conversation)
    rosterReady = true
    options.onRoster(roster())
  }

  const readRoster = (socket: WebSocket) => {
    send(socket, 'bot.list', {}, (frame) => {
      if (currentSocket() !== socket) return
      if (frame.ok) replaceRoster(frame.result as Result<'bot.list'>)
      else drop(socket, `bot.list failed: ${frame.error.message}`)
    })
  }

  const apply = (socket: WebSocket, frame: EventFrame) => {
    switch (frame.event) {
      case 'challenge':
      case 'message.delta':
      case 'send.latency':
        return
      case 'reset':
        lastSeq = frame.seq
        readRoster(socket)
        return
      case 'bot':
        if (frame.data.change === 'upsert') bots.set(frame.data.bot.id, frame.data.bot)
        else {
          bots.delete(frame.data.id)
          for (const [id, conversation] of conversations) {
            if (conversation.bot === frame.data.id) conversations.delete(id)
          }
        }
        options.onRoster(roster())
        break
      case 'conversation':
        conversations.set(frame.data.id, frame.data)
        options.onRoster(roster())
        break
      case 'read': {
        const conversation = conversations.get(frame.data.conversation)
        if (conversation) {
          conversations.set(conversation.id, {
            ...conversation,
            readSeq: frame.data.readSeq,
            unread: frame.data.unread,
          })
          options.onRoster(roster())
        }
        break
      }
      default:
        break
    }
    lastSeq = frame.seq
  }

  const finishHello = (socket: WebSocket) => {
    if (currentSocket() !== socket || !greeted) return
    attempt = 0
    lastError = null
    const fresh = lastSeq === null
    const nextDataId = greeted.dataId ?? null
    const dataChanged = lastDataId !== undefined && lastDataId !== nextDataId
    lastDataId = nextDataId
    if (dataChanged) {
      bots.clear()
      conversations.clear()
      rosterReady = false
    }
    const queued = held
    held = []
    let sawReset = false
    enter({ kind: 'live', socket })
    startRtt(socket)
    if (dataChanged) options.onRoster(roster())
    for (const frame of queued) {
      if (frame.event === 'reset') sawReset = true
      apply(socket, frame)
      options.onEvent?.(frame)
    }
    if ((fresh || dataChanged) && !sawReset) {
      if (lastSeq === null || dataChanged) lastSeq = greeted.eventSeq
      readRoster(socket)
    }
  }

  const serverOmittedRelease = (code: ErrorCode, message: string): boolean =>
    code === 'unknown_method' ||
    code === 'not_found' ||
    (code === 'unavailable' && message.includes('not available'))

  const confirmRelease = (socket: WebSocket) => {
    const version = options.appVersion ?? '0.1.0'
    const minServer = options.minServer ?? MIN_SERVER_VERSION
    send(socket, 'app.version', { version, minServer }, (frame) => {
      if (currentSocket() !== socket) return
      if (!frame.ok) {
        if (serverOmittedRelease(frame.error.code, frame.error.message)) {
          blockRelease(missingServerText(minServer))
          return
        }
        drop(socket, `release check failed: ${frame.error.message}`)
        return
      }
      const result = frame.result as Result<'app.version'>
      serverFeatures = result.features ?? null
      serverPstack = parseWorkerPstackMetadata(
        (result as Result<'app.version'> & { pstack?: unknown }).pstack,
      )
      const verdict = checkPeers({
        desktop: version,
        minServer,
        server: result.version,
        minDesktop: result.minDesktop,
      })
      if (verdict.kind === 'update') {
        blockRelease(verdict.text)
        return
      }
      if (serverFeatures?.includes('features.report')) {
        const events =
          options.sendLatency === true && serverFeatures.includes(SEND_LATENCY_FEATURE)
            ? EVENT_NAMES
            : EVENT_NAMES.filter((event) => event !== SEND_LATENCY_EVENT)
        const report = {
          events,
          ...(serverFeatures.includes('terminal.new') && supportsAppOnlyTerminal(serverFeatures)
            ? { deviceRequests: [...APP_DEVICE_REQUESTS] }
            : {}),
        }
        send(socket, 'features.report', report, () => undefined)
      }
      if (serverFeatures?.includes('machine.report')) {
        void (options.readMachineId ?? readMachineId)()
          .then((machineId) => {
            if (machineId === null || currentSocket() !== socket) return
            send(socket, 'machine.report', { machineId, version }, () => undefined)
          })
          .catch(() => undefined)
      }
      finishHello(socket)
    })
  }

  const hello = (socket: WebSocket, nonce: string) => {
    held = []
    enter({ kind: 'hello', socket })
    const signature = options.sign(helloSignedText(nonce))
    const params: Params<'hello'> = {
      protocol: PROTOCOL_VERSION,
      device: options.device,
      signature,
      lastSeq,
    }
    send(socket, 'hello', params, (frame) => {
      if (currentSocket() !== socket) return
      if (!frame.ok) {
        if (isRefusal(frame.error.code)) refuse(frame.error.code)
        else if (frame.error.code === 'moved' && frame.error.moved) movedAway(frame.error.moved)
        else drop(socket, `hello failed: ${frame.error.message}`)
        return
      }
      greeted = frame.result as Result<'hello'>
      confirmRelease(socket)
    })
  }

  const handleAsk = (socket: WebSocket, value: unknown) => {
    if (phase.kind !== 'live') return
    const reply = (frame: object) => {
      if (currentSocket() === socket && socket.readyState === 1) {
        socket.send(JSON.stringify(frame))
      }
    }
    const parsed = parsePrimaryFrame(value)
    if (!parsed.ok) {
      if (parsed.id === null) return
      const message = parsed.issues
        .map((issue) => `${issue.path} ${issue.message}`.trim())
        .join('; ')
        .slice(0, 2000)
      reply({ answer: parsed.id, ok: false, error: { code: parsed.code, message } })
      return
    }
    if (parsed.value.kind === 'cancel') {
      const ask = parsed.value.frame.cancel
      openAsks.get(ask)?.abort()
      openAsks.delete(ask)
      return
    }
    const { ask, name, params } = parsed.value.frame
    if (openAsks.has(ask)) return
    if (name === 'terminal.new' && !supportsAppOnlyTerminal(serverFeatures)) {
      reply({
        answer: ask,
        ok: false,
        error: { code: 'unavailable', message: TERMINAL_APP_ONLY_GUIDANCE },
      })
      return
    }
    const handler = options.onAsk
    if (handler === undefined) {
      reply({
        answer: ask,
        ok: false,
        error: { code: 'unknown_method', message: `this app does not answer ${name}` },
      })
      return
    }
    const controller = new AbortController()
    openAsks.set(ask, controller)
    void Promise.resolve()
      .then(() => handler(name, params, controller.signal))
      .then(
        (result) => {
          if (controller.signal.aborted || openAsks.get(ask) !== controller) return
          reply({ answer: ask, ok: true, result: result ?? {} })
        },
        (error: unknown) => {
          if (controller.signal.aborted || openAsks.get(ask) !== controller) return
          const raw = error instanceof Error ? error.message : String(error)
          const candidate =
            typeof error === 'object' && error !== null && 'code' in error
              ? (error as { code?: unknown }).code
              : undefined
          const code: ErrorCode =
            typeof candidate === 'string' && (ERROR_CODES as readonly string[]).includes(candidate)
              ? (candidate as ErrorCode)
              : 'unavailable'
          reply({ answer: ask, ok: false, error: { code, message: raw.slice(0, 2000) } })
        },
      )
      .finally(() => {
        if (openAsks.get(ask) === controller) openAsks.delete(ask)
      })
  }

  const receive = (socket: WebSocket, data: RawData) => {
    if (currentSocket() !== socket) return
    listen()
    const json = parseJson(textOf(data))
    if (json.ok && isPrimaryFrame(json.value)) {
      handleAsk(socket, json.value)
      return
    }
    const parsed = json.ok
      ? parseServerFrame(json.value, (id) => pending.get(id)?.method, 'open')
      : { ok: false as const, issues: json.issues }
    if (!parsed.ok) {
      const issue = parsed.issues[0]
      options.log?.(
        `the server sent a frame Classify cannot read (${issue ? `${issue.path} ${issue.message}` : 'unknown'})`,
      )
      blockRelease(UNREADABLE_TEXT)
      return
    }
    const frame = parsed.value
    if (frame.kind === 'unknown event') return
    if (frame.kind === 'response') {
      const call = pending.get(frame.frame.id)
      pending.delete(frame.frame.id)
      call?.answer(frame.frame)
      return
    }
    if (frame.frame.event === 'challenge') {
      if (phase.kind === 'opening') hello(socket, frame.frame.data.nonce)
      return
    }
    if (phase.kind === 'hello') {
      held.push(frame.frame)
      return
    }
    if (phase.kind === 'live') {
      apply(socket, frame.frame)
      options.onEvent?.(frame.frame)
    }
  }

  function open() {
    const socket = new WebSocket(options.url, { headers: options.headers() })
    enter({ kind: 'opening', socket })
    listen()
    socket.on('message', (data) => receive(socket, data))
    socket.on('ping', () => {
      if (currentSocket() === socket) listen()
    })
    socket.on('pong', () => {
      if (currentSocket() !== socket || pingSent === null) return
      rtt = Date.now() - pingSent
      pingSent = null
      options.onRtt?.(rtt)
    })
    socket.on('error', (error) => {
      lastError = error.message
    })
    socket.on('close', (code, reason) => {
      if (currentSocket() !== socket) return
      if (code === CLOSE_REVOKED) {
        refuse('revoked')
        return
      }
      const why =
        reason.length > 0 ? reason.toString('utf8') : (lastError ?? `closed (${String(code)})`)
      drop(socket, why)
    })
  }

  open()

  return {
    status,
    roster,
    rosterReady: () => rosterReady,
    pstackMetadata: () => (phase.kind === 'live' ? serverPstack : null),
    async call(method, params, answered) {
      const socket = phase.kind === 'live' ? phase.socket : null
      if (!socket)
        throw new ClassifyServerCallError('unavailable', 'Classify Server is not connected')
      if (!supports(serverFeatures, method))
        throw new FeatureMissingError({ side: 'server', feature: method })
      const frame = await new Promise<ResponseFrame>((resolve) => {
        send(socket, method, params, (response) => {
          if (response.ok) answered?.(response.result as Result<typeof method>)
          resolve(response)
        })
      })
      if (!frame.ok && frame.error.code === 'unknown_method') {
        throw new FeatureMissingError({ side: 'server', feature: method })
      }
      if (!frame.ok) throw new ClassifyServerCallError(frame.error.code, frame.error.message)
      if (method === 'bot.create') {
        const bot = frame.result as Result<'bot.create'>
        const created = params as Params<'bot.create'>
        let changed = !bots.has(bot.id)
        if (changed) bots.set(bot.id, bot)
        const conversationId = created.conversation
        if (
          conversationId &&
          !conversations.has(conversationId) &&
          ![...conversations.values()].some((row) => row.bot === bot.id && row.kind === 'main')
        ) {
          conversations.set(conversationId, {
            id: conversationId,
            bot: bot.id,
            kind: 'main',
            title: null,
            model: null,
            effort: null,
            permission: null,
            lastSeq: 0,
            readSeq: 0,
            unread: 0,
            lastAt: null,
            preview: null,
          })
          changed = true
        }
        if (changed) options.onRoster(roster())
      }
      if (method === 'team.delete' && conversations.delete((params as Params<'team.delete'>).id)) {
        options.onRoster(roster())
      }
      return frame.result as Result<typeof method>
    },
    hello: () => greeted,
    rtt: () => rtt,
    wake() {
      if (phase.kind === 'refused' || phase.kind === 'moved' || phase.kind === 'stopped') return
      const old = currentSocket()
      if (phase.kind === 'waiting') clearTimeout(phase.timer)
      attempt = 0
      open()
      failPending('reconnecting after wake')
      old?.terminate()
    },
    stop() {
      clearTimeout(silence)
      const socket = currentSocket()
      if (phase.kind === 'waiting') clearTimeout(phase.timer)
      enter({ kind: 'stopped' })
      failPending('Classify Server was removed')
      socket?.terminate()
    },
  }
}
