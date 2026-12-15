import type { SshForwardOptions } from '@chaeyn/maru-runner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MaruServerStatus } from '../../shared/connection'
import { FakeMaruServer } from './fake-server'
import { openReachLink, type ReachLink } from './link'
import { testDevice } from './test-device'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function sshLink() {
  const server = await FakeMaruServer.start()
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
  const statuses: MaruServerStatus[] = []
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
