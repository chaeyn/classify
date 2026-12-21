import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DISCORD_UPDATE_INTERVAL_MS } from './activity'
import { createDiscordClient, type IpcSocket } from './client'
import {
  createFrameDecoder,
  encodeFrame,
  OP_FRAME,
  OP_HANDSHAKE,
  OP_PING,
  OP_PONG,
  type IpcFrame,
} from './frame'
import { HANDSHAKE_TIMEOUT_MS } from './client'
import { createDiscordPresence } from './presence'

const OPENED = 1_700_000_000_000
const APP_ID = '123456789012345678'
const BOT = 'Nimbus'
const MESSAGE = 'secret message body'
const TITLE = 'Quarterly plan'

class FakeSocket {
  readonly chunks: Buffer[] = []
  ended = false
  destroyed = false
  private dataListeners: ((chunk: Buffer) => void)[] = []
  private closeListeners: (() => void)[] = []
  replyToHandshake = true

  write(data: Buffer): void {
    this.chunks.push(Buffer.from(data))
    const frame = this.frames().at(-1)
    if (this.replyToHandshake && frame?.op === OP_HANDSHAKE) {
      this.receive(OP_FRAME, {
        cmd: 'DISPATCH',
        evt: 'READY',
        data: { user: { username: 'secret-user' } },
      })
    }
  }

  end(): void {
    this.finish()
  }

  destroy(): void {
    this.destroyed = true
    this.finish()
  }

  on(event: 'data' | 'error' | 'close', listener: (value?: Buffer | Error) => void): void {
    if (event === 'data') this.dataListeners.push(listener as (chunk: Buffer) => void)
    else if (event === 'close') this.closeListeners.push(listener as () => void)
  }

  receive(op: number, payload: unknown): void {
    const chunk = encodeFrame(op, payload)
    for (const listener of this.dataListeners) listener(chunk)
  }

  frames(): IpcFrame[] {
    const decode = createFrameDecoder()
    return this.chunks.flatMap((chunk) => decode(chunk))
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  private finish(): void {
    if (this.ended) return
    this.ended = true
    for (const listener of [...this.closeListeners]) listener()
  }
}

let clock = OPENED
let sockets: FakeSocket[] = []
let connect: (path: string) => Promise<IpcSocket>

async function pass(ms: number): Promise<void> {
  clock += ms
  await vi.advanceTimersByTimeAsync(ms)
}

function harness(applicationId = APP_ID) {
  sockets = []
  connect = vi.fn(async () => {
    const socket = new FakeSocket()
    sockets.push(socket)
    return socket as IpcSocket
  })
  const client = createDiscordClient({
    applicationId,
    paths: ['/tmp/discord-ipc-0'],
    connect: (path) => connect(path),
    pid: 4242,
    openedAt: OPENED,
    now: () => clock,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(timer) }
    },
    random: () => 0,
    log: () => undefined,
  })
  const presence = createDiscordPresence(client)
  return { client, presence }
}

async function ready(): Promise<FakeSocket> {
  await vi.advanceTimersByTimeAsync(0)
  const socket = sockets.at(-1)
  if (!socket) throw new Error('Discord socket was not opened')
  return socket
}

beforeEach(() => {
  clock = OPENED
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Discord IPC client', () => {
  it('handshakes, then sets the activity with the fixed lines', async () => {
    const { client } = harness()
    client.setEnabled(true)
    const socket = await ready()
    const frames = socket.frames()
    expect(frames[0]).toEqual({ op: OP_HANDSHAKE, payload: { v: 1, client_id: APP_ID } })
    expect(frames[1]).toMatchObject({
      op: OP_FRAME,
      payload: {
        cmd: 'SET_ACTIVITY',
        args: {
          pid: 4242,
          activity: {
            details: 'Working with Classify Bots',
            state: 'Idle',
            timestamps: { start: OPENED },
            assets: { large_image: 'maru', large_text: 'Classify' },
            buttons: [{ label: 'Classify on GitHub', url: 'https://github.com/chaeyn/classify' }],
            instance: false,
          },
        },
      },
    })
    expect(socket.text()).not.toContain('secret-user')
  })

  it('answers a ping with a pong', async () => {
    const { client } = harness()
    client.setEnabled(true)
    const socket = await ready()
    socket.receive(OP_PING, { nonce: 'ping-1' })
    expect(socket.frames().at(-1)).toEqual({ op: OP_PONG, payload: { nonce: 'ping-1' } })
  })

  it('reconnects with back-off when Discord is not there yet', async () => {
    const { client } = harness()
    vi.mocked(connect).mockRejectedValueOnce(new Error('offline'))
    client.setEnabled(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sockets).toHaveLength(0)
    await pass(999)
    expect(sockets).toHaveLength(0)
    await pass(1)
    const socket = await ready()
    expect(socket.frames()[0]?.op).toBe(OP_HANDSHAKE)
    expect(socket.frames()[1]).toMatchObject({
      payload: { cmd: 'SET_ACTIVITY', args: { activity: { state: 'Idle' } } },
    })
  })

  it('reconnects when the handshake never finishes', async () => {
    const { client } = harness()
    vi.mocked(connect).mockImplementationOnce(async () => {
      const socket = new FakeSocket()
      socket.replyToHandshake = false
      sockets.push(socket)
      return socket as IpcSocket
    })
    client.setEnabled(true)
    const first = await ready()
    expect(first.frames()).toHaveLength(1)
    await pass(HANDSHAKE_TIMEOUT_MS)
    expect(first.destroyed).toBe(true)
    await pass(1000)
    const second = await ready()
    expect(second.frames()[0]?.op).toBe(OP_HANDSHAKE)
    expect(second.frames()[1]).toMatchObject({ payload: { cmd: 'SET_ACTIVITY' } })
  })

  it('shows Working or Idle at most every 15s, and never a bot name or message', async () => {
    const { client, presence } = harness()
    presence.noteRun({
      runId: 'turn-1',
      state: 'running',
      agentId: BOT,
      draft: MESSAGE,
      title: TITLE,
    } as {
      runId: string
      state: string
    })
    client.setEnabled(true)
    const socket = await ready()
    expect(socket.frames()[1]).toMatchObject({
      payload: { args: { activity: { state: 'Working', details: 'Working with Classify Bots' } } },
    })

    presence.noteRun({
      runId: 'turn-1',
      state: 'done',
      agentId: BOT,
      draft: MESSAGE,
      title: TITLE,
    } as {
      runId: string
      state: string
    })
    expect(socket.frames().filter((frame) => frame.op === OP_FRAME)).toHaveLength(1)
    await pass(DISCORD_UPDATE_INTERVAL_MS - 1)
    expect(socket.frames().filter((frame) => frame.op === OP_FRAME)).toHaveLength(1)
    await pass(1)
    const updates = socket.frames().filter((frame) => frame.op === OP_FRAME)
    expect(updates).toHaveLength(2)
    expect(updates[1]).toMatchObject({ payload: { args: { activity: { state: 'Idle' } } } })

    const text = socket.text()
    expect(text).not.toContain(BOT)
    expect(text).not.toContain(MESSAGE)
    expect(text).not.toContain(TITLE)
    expect(text).toContain('https://github.com/chaeyn/classify')
  })

  it('clears the activity when turned off or quit, and does not reconnect while off', async () => {
    const { client } = harness()
    client.setEnabled(true)
    const socket = await ready()
    client.setEnabled(false)
    const frames = socket.frames()
    expect(frames.at(-1)).toMatchObject({
      op: OP_FRAME,
      payload: { cmd: 'SET_ACTIVITY', args: { pid: 4242, activity: null } },
    })
    expect(socket.ended).toBe(true)
    await pass(60_000)
    expect(sockets).toHaveLength(1)

    client.setEnabled(true)
    const again = await ready()
    expect(again.frames()[1]).toMatchObject({
      payload: { args: { activity: { state: 'Idle' } } },
    })
    client.stop()
    expect(again.frames().at(-1)).toMatchObject({
      payload: { args: { activity: null } },
    })
    expect(again.ended).toBe(true)
    client.setEnabled(true)
    await pass(60_000)
    expect(sockets).toHaveLength(2)
  })

  it('does nothing when the application id is empty', async () => {
    const { client, presence } = harness('  ')
    presence.noteRun({ runId: 'turn-1', state: 'running' })
    client.setEnabled(true)
    await pass(60_000)
    expect(sockets).toHaveLength(0)
  })
})
