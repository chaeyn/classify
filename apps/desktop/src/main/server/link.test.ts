import { createServer } from 'node:http'
import type { SshForwardOptions } from '@chaeyn/classify-runner'
import { generateNoiseKeypair, type ConnectSession } from '@chaeyn/classify-protocol/connect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { dialKeyReach } from '../connect/dial'
import type { ClassifyServerStatus } from '../../shared/connection'
import { FakeClassifyServer } from './fake-server'
import { openReachLink, type ReachLink } from './link'
import { testDevice } from './test-device'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function sshLink() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('helper', 'Helper')
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const port = Number(new URL(server.url).port)
  let forward: SshForwardOptions | null = null
  const stop = vi.fn()
  const link: ReachLink = openReachLink({
    reach: { kind: 'ssh', host: 'test-box', port: 8787 },
    device,
    sign: keys.sign,
    headers: () => undefined,
    log: () => undefined,
    client: { delay: () => 5 },
    forward: (options) => {
      forward = options
      options.onStatus({ kind: 'starting' })
      return { stop }
    },
  })
  cleanups.push(() => link.stop())
  const statuses: ClassifyServerStatus[] = []
  const rtts: (number | null)[] = []
  link.attach({
    status: (status) => statuses.push(status),
    rtt: (rtt) => rtts.push(rtt),
    roster: () => {},
    event: () => {},
  })
  const emit: SshForwardOptions['onStatus'] = (status) => forward?.onStatus(status)
  return { link, port, emit, statuses, rtts, stop, forward: () => forward }
}

describe('openReachLink over ssh', () => {
  it('asks the forward for the host and the server port, and dials the local port it reports', async () => {
    const h = await sshLink()
    expect(h.forward()).toMatchObject({ host: 'test-box', port: 8787 })
    expect(h.link.status()).toEqual({ kind: 'connecting' })
    expect(h.link.url()).toBeNull()
    h.emit({ kind: 'up', port: h.port })
    expect(h.link.url()).toBe(`ws://127.0.0.1:${String(h.port)}`)
    await vi.waitFor(() => expect(h.link.status()).toEqual({ kind: 'connected' }))
    await vi.waitFor(() => expect(h.link.roster().bots.map((bot) => bot.id)).toEqual(['helper']))
  })

  it('shows why ssh stopped and keeps the last roster until it is back', async () => {
    const h = await sshLink()
    h.emit({ kind: 'up', port: h.port })
    await vi.waitFor(() => expect(h.link.roster().bots).toHaveLength(1))
    const reason = 'ssh to test-box: Connection closed by remote host.'
    h.emit({ kind: 'down', reason, retryInMs: 1000 })
    expect(h.link.status()).toEqual({ kind: 'reconnecting', retryInMs: 1000, reason })
    expect(h.statuses.at(-1)).toEqual({ kind: 'reconnecting', retryInMs: 1000, reason })
    expect(h.link.client()).toBeNull()
    expect(h.link.url()).toBeNull()
    expect(h.link.roster().bots).toHaveLength(1)
  })

  it('stops the forward when it stops', async () => {
    const h = await sshLink()
    h.link.stop()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('reports the ssh path and the RTT it measures once connected', async () => {
    const h = await sshLink()
    expect(h.link.path()).toBeNull()
    h.emit({ kind: 'up', port: h.port })
    await vi.waitFor(() => expect(h.link.status()).toEqual({ kind: 'connected' }))
    expect(h.link.path()).toMatchObject({ kind: 'ssh', host: 'test-box', port: 8787 })
    await vi.waitFor(() => expect(h.link.path()?.rtt).toEqual(expect.any(Number)))
  })

  it('publishes the ping round-trip time without pushing a status view', async () => {
    const h = await sshLink()
    h.emit({ kind: 'up', port: h.port })
    await vi.waitFor(() => expect(h.link.status()).toEqual({ kind: 'connected' }))
    await vi.waitFor(() => expect(h.rtts.some((rtt) => typeof rtt === 'number')).toBe(true))
    expect(h.statuses.filter((status) => status.kind === 'connected')).toHaveLength(1)
  })
})

describe('openReachLink over key reach', () => {
  it('cancels an in-flight dial and starts a new one when the network changes during keyConnecting', async () => {
    const server = await FakeClassifyServer.start()
    cleanups.push(() => server.close())
    const keys = testDevice()
    const device = server.addDevice(keys.publicKey)
    const noise = generateNoiseKeypair()
    const signals: AbortSignal[] = []
    let triggerNetworkChange: () => void = () => undefined
    let resolveSecondDial: (session: ConnectSession) => void = () => undefined
    const fakeSession = {
      id: 'session-2',
      closed: false,
      hasPath: true,
      path: { id: 1, rank: 2, kind: 'relay', rtt: 10 },
      paths: [{ id: 1, rank: 2, kind: 'relay', rtt: 10 }],
      pathIdFor: (kind: string) => (kind === 'relay' ? 1 : null),
      addPathListener: () => () => undefined,
      addCloseListener: () => () => undefined,
      waitForPong: async () => false,
      ping: () => undefined,
      close: () => undefined,
    } as unknown as ConnectSession

    const link = openReachLink({
      reach: {
        kind: 'key',
        server: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
        publicKey: keys.publicKey,
        relays: ['http://127.0.0.1:9'],
      },
      device,
      sign: keys.sign,
      headers: () => undefined,
      log: () => undefined,
      privateKey: keys.privateKey,
      noise,
      connect: {
        dial: (_reach, _key, _noise, options) => {
          if (options?.signal !== undefined) signals.push(options.signal)
          if (signals.length === 1) {
            return new Promise<ConnectSession>((_resolve, reject) => {
              options?.signal?.addEventListener(
                'abort',
                () => reject(new Error('the relay dial was cancelled')),
                { once: true },
              )
            })
          }
          return new Promise<ConnectSession>((resolve) => {
            resolveSecondDial = resolve
          })
        },
        startBridge: async () => ({
          url: server.url,
          close: async () => undefined,
        }),
        startDirect: () => ({
          start: async () => undefined,
          restart: async () => undefined,
          transport: () => null,
          close: () => undefined,
        }),
        watchNetwork: (onChange) => {
          triggerNetworkChange = () => onChange('sig-2', 'sig-1')
          return () => undefined
        },
      },
    })
    cleanups.push(() => link.stop())

    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]?.aborted).toBe(false)
    triggerNetworkChange()
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    resolveSecondDial(fakeSession)
    await vi.waitFor(() => expect(link.status()).toEqual({ kind: 'connected' }))
  })

  it('fails after the handshake timeout when the peer never answers', async () => {
    const http = createServer()
    const wss = new WebSocketServer({ server: http })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    cleanups.push(async () => {
      for (const socket of wss.clients) socket.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      http.closeAllConnections()
      await new Promise<void>((resolve) => http.close(() => resolve()))
    })
    const keys = testDevice()
    const noise = generateNoiseKeypair()
    const logs: string[] = []
    const link = openReachLink({
      reach: {
        kind: 'key',
        server: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
        publicKey: keys.publicKey,
        relays: [`http://127.0.0.1:${String(address.port)}`],
      },
      device: 'test-device',
      sign: keys.sign,
      headers: () => undefined,
      log: (message) => logs.push(message),
      privateKey: keys.privateKey,
      noise,
      connect: {
        dial: (reach, privateKey, dialNoise, options) =>
          dialKeyReach(reach, privateKey, dialNoise, { ...options, handshakeTimeoutMs: 60 }),
        watchNetwork: () => () => undefined,
      },
    })
    cleanups.push(() => link.stop())

    await vi.waitFor(() =>
      expect(logs.some((line) => /handshake timed out/i.test(line))).toBe(true),
    )
    expect(link.status()).toMatchObject({
      kind: 'reconnecting',
      reason: expect.stringMatching(/handshake timed out/i),
    })
  })
})
