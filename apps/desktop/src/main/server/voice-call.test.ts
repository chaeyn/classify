import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { teamSessionKey } from '../../shared/teams'
import {
  VOICE_CALL_CHANNELS,
  VOICE_CALL_TEAM_FEATURE,
  type VoiceCallEvent,
  type VoiceCallOpenResult,
} from '../../shared/voice'
import { conversationSessionKey } from './assistant'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'
import { createVoiceCallService } from './voice-call'
import { registerVoiceCallIpc } from './voice-call-ipc'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []
const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

const SESSION_KEY = 'agent:scout:main'
const SECRET_HEADER = 'Bearer secret-token-value'

type ConnectionState = { connected: boolean; url: string }

async function connected(
  options: { enable?: boolean; team?: boolean; teamFeature?: boolean } = {},
) {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  server.createBot('scout', 'Scout')
  if (options.team) {
    server.createBot('writer', 'Writer')
    server.createTeam('desk', 'Desk', 'scout', ['scout', 'writer'])
  }
  if (options.enable ?? true) server.enableVoiceCall()
  if (options.teamFeature === false) {
    server.features = (server.features ?? []).filter((feature) => feature !== VOICE_CALL_TEAM_FEATURE)
  }
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    delay: () => 5,
  })
  clients.push(client)
  await until(() => client.status().kind === 'connected')
  const state: ConnectionState = { connected: true, url: server.url }
  const events: VoiceCallEvent[] = []
  const logs: string[] = []
  let connectionListener: (() => void) | null = null
  const service = createVoiceCallService({
    call: (method, params) => client.call(method, params),
    hasFeature: (feature) => {
      const status = client.status()
      return status.kind === 'connected' && status.features?.includes(feature) === true
    },
    isConnected: () => state.connected,
    serverUrl: () => state.url,
    headers: () => ({ authorization: SECRET_HEADER }),
    conversationOf: options.team
      ? (sessionKey) => {
          const conversation = client
            .roster()
            .conversations.find((candidate) => conversationSessionKey(candidate) === sessionKey)
          return conversation ? conversation.id : null
        }
      : (sessionKey) => (sessionKey === SESSION_KEY ? 'scout-main' : null),
    language: () => 'ko',
    emit: (event) => events.push(event),
    onConnectionChange: (listener) => {
      connectionListener = listener
      return () => {
        connectionListener = null
      }
    },
    log: (message) => logs.push(message),
  })
  cleanups.push(() => {
    service.stop()
  })
  return {
    server,
    client,
    service,
    events,
    logs,
    state,
    triggerConnectionChange: () => connectionListener?.(),
  }
}

class FakeSender extends EventEmitter {
  readonly sent: { channel: string; args: unknown[] }[] = []

  getType(): string {
    return 'window'
  }

  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args })
  }
}

function fakeIpc() {
  const handles = new Map<string, (event: { sender: unknown }, ...args: unknown[]) => unknown>()
  const listeners = new Map<string, Set<(event: { sender: unknown }, ...args: unknown[]) => void>>()
  const ipc = {
    handle: vi.fn(
      (channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => unknown) => {
        handles.set(channel, fn)
      },
    ),
    removeHandler: vi.fn((channel: string) => {
      handles.delete(channel)
    }),
    on: vi.fn((channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => void) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(fn)
      listeners.set(channel, set)
    }),
    removeListener: vi.fn(
      (channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => void) => {
        listeners.get(channel)?.delete(fn)
      },
    ),
  }
  const invoke = async (channel: string, sender: unknown, ...args: unknown[]) => {
    const handler = handles.get(channel)
    if (!handler) throw new Error(`no handler for ${channel}`)
    return handler({ sender }, ...args)
  }
  const send = (channel: string, sender: unknown, ...args: unknown[]) => {
    for (const listener of listeners.get(channel) ?? []) listener({ sender }, ...args)
  }
  return { ipc, invoke, send, handles, listeners }
}

async function setupIpc() {
  const h = await connected()
  const sender = new FakeSender()
  const logs: string[] = []
  const events: VoiceCallEvent[] = []
  const service = createVoiceCallService({
    call: (method, params) => h.client.call(method, params),
    hasFeature: (feature) => {
      const status = h.client.status()
      return status.kind === 'connected' && status.features?.includes(feature) === true
    },
    isConnected: () => true,
    serverUrl: () => h.server.url,
    headers: () => undefined,
    conversationOf: (sessionKey) => (sessionKey === SESSION_KEY ? 'scout-main' : null),
    language: () => null,
    emit: (event) => {
      events.push(event)
      sender.send(VOICE_CALL_CHANNELS.event, event)
    },
    log: (message) => logs.push(message),
  })
  const fake = fakeIpc()
  const stop = registerVoiceCallIpc({ ipc: fake.ipc as never, service })
  cleanups.push(() => {
    stop()
    service.stop()
  })
  return { ...h, sender, events, logs, service, stop, ...fake }
}

function collectStrings(value: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof value === 'string') {
    out.push(value)
    return out
  }
  if (value instanceof Uint8Array) return out
  if (value && typeof value === 'object') {
    if (seen.has(value)) return out
    seen.add(value)
    for (const item of Object.values(value)) collectStrings(item, out, seen)
  }
  return out
}

describe('voice call service', () => {
  it('opens a call, forwards validated events, sends control frames, and encodes audio frames', async () => {
    const h = await connected()
    const opened = await h.service.open({ session: 'session-0001', sessionKey: SESSION_KEY })
    expect(opened).toEqual({ ok: true, value: { session: 'session-0001' } })
    expect(h.server.voiceCallOpens).toEqual([{ conversation: 'scout-main', language: 'ko' }])
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    expect(h.server.upgradeHeaders.some((headers) => headers.authorization === SECRET_HEADER)).toBe(
      true,
    )
    const before = h.events.length

    h.server.sendVoiceCallFrame(call, { type: 'state', turn: 1, phase: 'working' })
    h.server.sendVoiceCallFrame(call, {
      type: 'transcript',
      turn: 1,
      text: 'Plan',
      final: false,
    })
    h.server.sendVoiceCallFrame(call, {
      type: 'transcript',
      turn: 1,
      text: 'Plan my day',
      final: true,
    })
    h.server.sendVoiceCallFrame(call, { type: 'reply', turn: 1, text: 'Sure.' })
    h.server.sendVoiceCallFrame(call, { type: 'reply.reset', turn: 1 })
    h.server.sendVoiceCallFrame(call, { type: 'speech.start', turn: 1, rate: 24_000 })
    h.server.sendVoiceCallAudio(call, 1, 0, Uint8Array.of(0, 0x40))
    h.server.sendVoiceCallFrame(call, { type: 'speech.end', turn: 1 })
    h.server.sendVoiceCallFrame(call, { type: 'turn.done', turn: 1, waitingFor: 'approval' })
    h.server.sendVoiceCallFrame(call, {
      type: 'turn.done',
      turn: 2,
      waitingFor: null,
      mergedInto: 3,
    })
    h.server.sendVoiceCallFrame(call, {
      type: 'error',
      turn: 2,
      code: 'stt_failed',
      message: 'engine stalled',
      fatal: false,
    })
    await until(() => h.events.length === before + 11)
    const received = h.events.slice(before)
    expect(received.map((event) => event.kind)).toEqual([
      'state',
      'transcript',
      'transcript',
      'reply',
      'reply-reset',
      'speech-start',
      'speech-audio',
      'speech-end',
      'turn-done',
      'turn-done',
      'error',
    ])
    expect(received[0]).toEqual({
      session: 'session-0001',
      kind: 'state',
      turn: 1,
      phase: 'working',
    })
    expect(received[6]).toEqual({
      session: 'session-0001',
      kind: 'speech-audio',
      turn: 1,
      audio: Uint8Array.of(0, 0x40),
    })
    expect(received[8]).toEqual({
      session: 'session-0001',
      kind: 'turn-done',
      turn: 1,
      waitingFor: 'approval',
    })
    expect(received[9]).toEqual({
      session: 'session-0001',
      kind: 'turn-done',
      turn: 2,
      waitingFor: null,
      mergedInto: 3,
    })
    expect(received[10]).toEqual({
      session: 'session-0001',
      kind: 'error',
      turn: 2,
      code: 'stt_failed',
      message: 'engine stalled',
      fatal: false,
    })

    h.service.control('session-0001', { type: 'turn.start', turn: 1 })
    h.service.control('session-0001', { type: 'turn.end', turn: 1 })
    h.service.audio('session-0001', 1, Uint8Array.of(1, 2, 3, 4))
    h.service.audio('session-0001', 1, Uint8Array.of(5, 6))
    await h.service.interrupt('session-0001', 1)
    await until(() => h.server.voiceCallAudio.length === 2)
    expect(h.server.voiceCallFrames).toEqual([
      { call, frame: { type: 'turn.start', turn: 1 } },
      { call, frame: { type: 'turn.end', turn: 1 } },
    ])
    expect(h.server.voiceCallAudio).toEqual([
      { call, frame: { kind: 1, turn: 1, seq: 0, audio: Uint8Array.of(1, 2, 3, 4) } },
      { call, frame: { kind: 1, turn: 1, seq: 1, audio: Uint8Array.of(5, 6) } },
    ])
    expect(h.server.voiceCallInterrupts).toEqual([{ call, turn: 1 }])
    await h.service.close('session-0001')
    expect(h.server.voiceCallCloses).toEqual([{ call }])
  })

  it('ends the call visibly instead of losing words or growing a stalled socket buffer', async () => {
    const h = await connected()
    const opened = await h.service.open({ session: 'session-0002', sessionKey: SESSION_KEY })
    expect(opened.ok).toBe(true)
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    const resume = h.server.pauseVoiceCallSocket(call)
    const chunk = new Uint8Array(131_072)
    for (let index = 0; index < 120; index += 1) {
      h.service.audio('session-0002', 1, chunk)
    }
    expect(h.events.filter((event) => event.kind === 'disconnected')).toHaveLength(1)
    resume()
    await until(() => h.server.voiceCallAudio.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(h.server.voiceCallAudio.length).toBeLessThan(120)
    expect(h.server.voiceCallAudio.map((entry) => entry.frame.seq)).toEqual(
      h.server.voiceCallAudio.map((_, index) => index),
    )
    await h.service.close('session-0002')
  })

  it('releases the call and fails before ready when the ticket is refused', async () => {
    const h = await connected()
    h.server.voiceCallRefuseTicket = true
    const opened = await h.service.open({ session: 'session-0003', sessionKey: SESSION_KEY })
    expect(opened).toEqual({
      ok: false,
      code: 'failed',
      error: 'bad ticket',
    })
    await until(() => h.server.voiceCallCloses.length === 1)
    expect(h.events).toEqual([])
  })

  it('reports a missing engine before ready', async () => {
    const h = await connected()
    h.server.voiceCallReadyError = { code: 'no_stt', message: 'No speech engine is ready.' }
    expect(await h.service.open({ session: 'session-0004', sessionKey: SESSION_KEY })).toEqual({
      ok: false,
      code: 'no-stt',
      error: 'No speech engine is ready.',
    })
    await until(() => h.server.activeVoiceCall() === null)
    h.server.voiceCallReadyError = {
      code: 'no_tts',
      message: 'No speech engine is ready to speak.',
    }
    expect(await h.service.open({ session: 'session-0005', sessionKey: SESSION_KEY })).toEqual({
      ok: false,
      code: 'no-tts',
      error: 'No speech engine is ready to speak.',
    })
    expect(h.events).toEqual([])
  })

  it('closes whatever opens later when the call ends while it is still opening', async () => {
    const h = await connected()
    h.server.voiceCallAutoReady = false
    const pending = h.service.open({ session: 'session-0006', sessionKey: SESSION_KEY })
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    await until(() => h.server.voiceCallSocketOpen(call))
    await h.service.close('session-0006')
    expect(await pending).toEqual({ ok: false, code: 'failed', error: 'The call was closed.' })
    await until(() => h.server.voiceCallCloses.some((entry) => entry.call === call))
    await until(() => !h.server.voiceCallSocketOpen(call))
  })

  it('closes the call when the server connection changes', async () => {
    const h = await connected()
    expect((await h.service.open({ session: 'session-0007', sessionKey: SESSION_KEY })).ok).toBe(
      true,
    )
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    h.state.url = 'ws://127.0.0.1:9'
    h.triggerConnectionChange()
    await until(() => h.events.some((event) => event.kind === 'disconnected'))
    await until(() => h.server.voiceCallCloses.some((entry) => entry.call === call))
    expect(h.server.activeVoiceCall()).toBeNull()
  })

  it('closes the known call and retries once after a conflict', async () => {
    const h = await connected()
    const first = await h.service.open({ session: 'session-0008', sessionKey: SESSION_KEY })
    expect(first.ok).toBe(true)
    await until(() => h.server.activeVoiceCall() !== null)
    const firstCall = h.server.activeVoiceCall() as string
    const second = await h.service.open({ session: 'session-0009', sessionKey: SESSION_KEY })
    expect(second).toEqual({ ok: true, value: { session: 'session-0009' } })
    expect(h.server.voiceCallCloses).toEqual([{ call: firstCall }])
    expect(h.events).toContainEqual({ session: 'session-0008', kind: 'disconnected' })
    expect(h.server.voiceCallOpens).toHaveLength(2)
    await until(() => h.server.activeVoiceCall() !== null)
  })

  it('falls back when a conflict remains after one retry', async () => {
    const h = await connected()
    h.server.voiceCallConflictNext = 2
    expect(await h.service.open({ session: 'session-0010', sessionKey: SESSION_KEY })).toEqual({
      ok: false,
      code: 'conflict',
      error: 'this device already has an open call',
    })
    expect(h.server.voiceCallOpens).toEqual([])
    expect(h.server.voiceCallCloses).toEqual([])
  })

  it('opens a team call on the team conversation with the leader as the call bot', async () => {
    const h = await connected({ team: true })
    await until(() => h.client.roster().conversations.some((entry) => entry.id === 'desk'))
    const teamKey = teamSessionKey('scout', 'desk')
    expect(await h.service.open({ session: 'session-team-1', sessionKey: teamKey })).toEqual({
      ok: true,
      value: { session: 'session-team-1' },
    })
    expect(h.server.voiceCallOpens).toEqual([{ conversation: 'desk', language: 'ko' }])
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    expect(h.server.voiceCallBots).toEqual([{ call, conversation: 'desk', bot: 'scout' }])
    const before = h.events.length
    h.server.sendVoiceCallFrame(call, { type: 'state', turn: 1, phase: 'listening' })
    h.server.sendVoiceCallFrame(call, {
      type: 'transcript',
      turn: 1,
      text: 'Plan the launch',
      final: true,
    })
    await until(() => h.events.length === before + 2)
    expect(h.events.slice(before)).toEqual([
      { session: 'session-team-1', kind: 'state', turn: 1, phase: 'listening' },
      {
        session: 'session-team-1',
        kind: 'transcript',
        turn: 1,
        text: 'Plan the launch',
        final: true,
      },
    ])
    await h.service.close('session-team-1')
  })

  it('refuses a team call on a server without team call support and maps the legacy refusal', async () => {
    const old = await connected({ team: true, teamFeature: false })
    await until(() => old.client.roster().conversations.some((entry) => entry.id === 'desk'))
    const teamKey = teamSessionKey('scout', 'desk')
    expect(await old.service.open({ session: 'session-team-2', sessionKey: teamKey })).toEqual({
      ok: false,
      code: 'outdated',
      error: 'Update Classify Server to start voice calls in team chats.',
    })
    expect(old.server.voiceCallOpens).toEqual([])
    expect(await old.service.open({ session: 'session-team-3', sessionKey: SESSION_KEY })).toEqual({
      ok: true,
      value: { session: 'session-team-3' },
    })
    await old.service.close('session-team-3')

    const legacy = await connected({ team: true })
    await until(() => legacy.client.roster().conversations.some((entry) => entry.id === 'desk'))
    legacy.server.voiceCallLegacyTeamRefusal = true
    expect(
      await legacy.service.open({ session: 'session-team-4', sessionKey: teamKey }),
    ).toEqual({
      ok: false,
      code: 'outdated',
      error: 'Update Classify Server to start voice calls in team chats.',
    })
    expect(legacy.server.voiceCallOpens).toEqual([])
  })

  it('uses the team leader row when the conversation bot is not the leader', async () => {
    const h = await connected({ team: true })
    await until(() => h.client.roster().conversations.some((entry) => entry.id === 'desk'))
    h.server.updateConversation('desk', { bot: 'writer' })
    await until(
      () =>
        h.client.roster().conversations.find((entry) => entry.id === 'desk')?.bot === 'writer',
    )
    const teamKey = teamSessionKey('writer', 'desk')
    expect(await h.service.open({ session: 'session-team-6', sessionKey: teamKey })).toEqual({
      ok: true,
      value: { session: 'session-team-6' },
    })
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    expect(h.server.voiceCallBots).toEqual([{ call, conversation: 'desk', bot: 'scout' }])
    await h.service.close('session-team-6')
  })

  it('refuses a team call when the team has no leader', async () => {
    const h = await connected({ team: true })
    h.server.importTeam('nolead', 'No leader', 'writer')
    await until(() => h.client.roster().conversations.some((entry) => entry.id === 'nolead'))
    const teamKey = teamSessionKey('writer', 'nolead')
    expect(await h.service.open({ session: 'session-team-5', sessionKey: teamKey })).toEqual({
      ok: false,
      code: 'failed',
      error: 'this team has no leader',
    })
    expect(h.server.voiceCallOpens).toEqual([])
  })

  it('reports an old server without the voice-call feature and an offline server', async () => {
    const old = await connected({ enable: false })
    expect(await old.service.open({ session: 'session-0011', sessionKey: SESSION_KEY })).toEqual({
      ok: false,
      code: 'outdated',
      error: 'Update Classify Server to start voice calls.',
    })
    const offline = await connected()
    offline.state.connected = false
    expect(
      await offline.service.open({ session: 'session-0012', sessionKey: SESSION_KEY }),
    ).toEqual({
      ok: false,
      code: 'offline',
      error: 'Classify Server is not connected.',
    })
  })
})

describe('voice call IPC', () => {
  it('opens through IPC with validated input and keeps ticket, URL, and credentials out of payloads', async () => {
    const h = await setupIpc()
    const opened = (await h.invoke(VOICE_CALL_CHANNELS.open, h.sender, {
      session: 'session-1001',
      sessionKey: SESSION_KEY,
    })) as VoiceCallOpenResult
    expect(opened).toEqual({ ok: true, value: { session: 'session-1001' } })
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    h.server.sendVoiceCallFrame(call, {
      type: 'transcript',
      turn: 1,
      text: 'Hello',
      final: true,
    })
    h.server.sendVoiceCallFrame(call, { type: 'speech.start', turn: 1, rate: 24_000 })
    h.server.sendVoiceCallAudio(call, 1, 0, Uint8Array.of(0, 0x40))
    h.server.sendVoiceCallFrame(call, { type: 'speech.end', turn: 1 })
    await until(() => h.sender.sent.length >= 5)
    h.send(VOICE_CALL_CHANNELS.control, h.sender, 'session-1001', { type: 'turn.start', turn: 1 })
    h.send(VOICE_CALL_CHANNELS.audio, h.sender, 'session-1001', 1, Uint8Array.of(1, 2, 3, 4))
    await until(() => h.server.voiceCallAudio.length === 1)
    await h.invoke(VOICE_CALL_CHANNELS.interrupt, h.sender, 'session-1001', 1)
    await until(() => h.server.voiceCallInterrupts.length === 1)
    await h.invoke(VOICE_CALL_CHANNELS.close, h.sender, 'session-1001')

    const ticket = h.server.voiceCallTicketsIssued[0] as string
    const payloads = [opened, ...h.sender.sent.flatMap((entry) => entry.args)]
    const strings = collectStrings(payloads)
    expect(strings.some((value) => value.includes(ticket))).toBe(false)
    expect(strings.some((value) => value.includes(SECRET_HEADER))).toBe(false)
    expect(strings.some((value) => value.includes('127.0.0.1'))).toBe(false)
    expect(strings.some((value) => value.includes(call))).toBe(false)
  })

  it('rejects invalid or unowned IPC arguments and non-window senders', async () => {
    const h = await setupIpc()
    const other = new FakeSender()
    expect(
      await h.invoke(VOICE_CALL_CHANNELS.open, other, {
        session: 'session-1002',
        sessionKey: SESSION_KEY,
      }),
    ).toEqual({ ok: true, value: { session: 'session-1002' } })
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    expect(await h.invoke(VOICE_CALL_CHANNELS.open, h.sender, { session: 'x' })).toEqual({
      ok: false,
      code: 'failed',
      error: 'Invalid voice call.',
    })
    expect(
      await h.invoke(
        VOICE_CALL_CHANNELS.open,
        { getType: () => 'webview' },
        {
          session: 'session-1003',
          sessionKey: SESSION_KEY,
        },
      ),
    ).toEqual({ ok: false, code: 'failed', error: 'Invalid sender.' })
    h.send(VOICE_CALL_CHANNELS.control, h.sender, 'session-1002', { type: 'turn.start', turn: 1 })
    h.send(VOICE_CALL_CHANNELS.control, other, 'session-1002', { type: 'bogus', turn: 1 })
    h.send(VOICE_CALL_CHANNELS.audio, h.sender, 'session-1002', 1, Uint8Array.of(1, 2, 3))
    h.send(VOICE_CALL_CHANNELS.audio, other, 'session-1002', 1, Uint8Array.of(1, 2, 3))
    h.send(VOICE_CALL_CHANNELS.audio, other, 'session-1002', 1, new Uint8Array(131_074))
    await h.invoke(VOICE_CALL_CHANNELS.interrupt, h.sender, 'session-1002', 1)
    await h.invoke(VOICE_CALL_CHANNELS.interrupt, h.sender, 'session-1002', -1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.server.voiceCallFrames).toEqual([])
    expect(h.server.voiceCallAudio).toEqual([])
    expect(h.server.voiceCallInterrupts).toEqual([])
    h.send(VOICE_CALL_CHANNELS.control, other, 'session-1002', { type: 'turn.start', turn: 1 })
    h.send(VOICE_CALL_CHANNELS.audio, other, 'session-1002', 1, Uint8Array.of(1, 2))
    await until(() => h.server.voiceCallAudio.length === 1)
    expect(h.server.voiceCallFrames).toEqual([{ call, frame: { type: 'turn.start', turn: 1 } }])
    await h.invoke(VOICE_CALL_CHANNELS.close, other, 'session-1002')
    await until(() => h.server.voiceCallCloses.some((entry) => entry.call === call))
  })

  it('closes the call when the window closes, reloads, or crashes', async () => {
    const cases = [
      (sender: FakeSender) => sender.emit('destroyed'),
      (sender: FakeSender) => sender.emit('render-process-gone', {}, { reason: 'crashed' }),
      (sender: FakeSender) =>
        sender.emit('did-start-navigation', {}, 'app://index.html', false, true),
    ]
    for (let index = 0; index < cases.length; index += 1) {
      const h = await setupIpc()
      const session = `session-110${String(index)}`
      const opened = (await h.invoke(VOICE_CALL_CHANNELS.open, h.sender, {
        session,
        sessionKey: SESSION_KEY,
      })) as VoiceCallOpenResult
      expect(opened.ok).toBe(true)
      await until(() => h.server.activeVoiceCall() !== null)
      const call = h.server.activeVoiceCall() as string
      cases[index]?.(h.sender)
      await until(() => h.server.voiceCallCloses.some((entry) => entry.call === call))
      await until(() => !h.server.voiceCallSocketOpen(call))
      h.sender.emit('did-start-navigation', {}, 'app://index.html', true, true)
      h.stop()
      await h.service.close(session)
    }
  })

  it('closes a call that is still opening when the window goes away', async () => {
    const h = await setupIpc()
    h.server.voiceCallAutoReady = false
    const pending = h.invoke(VOICE_CALL_CHANNELS.open, h.sender, {
      session: 'session-1200',
      sessionKey: SESSION_KEY,
    }) as Promise<VoiceCallOpenResult>
    await until(() => h.server.activeVoiceCall() !== null)
    const call = h.server.activeVoiceCall() as string
    await until(() => h.server.voiceCallSocketOpen(call))
    h.sender.emit('destroyed')
    expect(await pending).toEqual({ ok: false, code: 'failed', error: 'The call was closed.' })
    await until(() => h.server.voiceCallCloses.some((entry) => entry.call === call))
  })
})
