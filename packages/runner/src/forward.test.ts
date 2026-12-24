import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forwardDelay,
  sshForwardArgs,
  sshForwardFailure,
  startSshForward,
  type SshForward,
  type SshForwardStatus,
} from './forward.js'
import { writeFakeSsh } from './test-support.js'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function echoServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => socket.pipe(socket))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  )
  const address = server.address()
  return {
    server,
    port: typeof address === 'object' && address ? address.port : 0,
  }
}

async function fakeSsh() {
  const dir = await mkdtemp(join(tmpdir(), 'classify-forward-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return { dir, ssh: await writeFakeSsh(dir), pids: join(dir, 'pids') }
}

function start(options: { ssh: string; port: number; env?: NodeJS.ProcessEnv }) {
  const statuses: SshForwardStatus[] = []
  const forward: SshForward = startSshForward({
    host: 'test-box',
    port: options.port,
    ssh: options.ssh,
    env: { ...process.env, ...options.env },
    delay: () => 20,
    onStatus: (status) => statuses.push(status),
  })
  cleanups.push(() => {
    forward.stop()
  })
  const ups = () => statuses.filter((status) => status.kind === 'up')
  return { forward, statuses, ups }
}

async function roundTrip(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text))
    socket.setEncoding('utf8').once('data', (chunk: string) => {
      socket.destroy()
      resolve(chunk)
    })
    socket.on('close', () => {
      reject(new Error('closed'))
    })
    socket.on('error', reject)
  })
}

describe('sshForwardArgs', () => {
  it('runs ssh without a shell, a prompt, or a shared connection, bound to loopback', () => {
    expect(sshForwardArgs('test-box', 40001, 8787)).toEqual([
      '-N',
      '-o',
      'BatchMode=yes',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ConnectTimeout=8',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ControlMaster=no',
      '-o',
      'ControlPath=none',
      '-L',
      '127.0.0.1:40001:127.0.0.1:8787',
      'test-box',
    ])
  })
})

describe('forwardDelay', () => {
  it('starts at one second, doubles, and stops at thirty', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(forwardDelay)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ])
  })
})

describe('sshForwardFailure', () => {
  it('names a host that asks for a password', () => {
    expect(
      sshForwardFailure('test-box', 255, null, 'tester@test-box: Permission denied (password).\n'),
    ).toBe('ssh to test-box asks for a password. Set up a key, or use an address.')
  })

  it('shows the last line ssh printed, or how it ended', () => {
    expect(
      sshForwardFailure(
        'test-box',
        255,
        null,
        'ssh: connect to host test-box port 22: Connection refused\n',
      ),
    ).toBe('ssh to test-box: connect to host test-box port 22: Connection refused.')
    expect(sshForwardFailure('test-box', null, 'SIGKILL', '')).toBe(
      'ssh to test-box stopped (SIGKILL).',
    )
    expect(sshForwardFailure('test-box', 1, null, '')).toBe('ssh to test-box exited (1).')
  })
})

describe('startSshForward', () => {
  it('reports a local port that reaches the remote port', async () => {
    const remote = await echoServer()
    const { ssh } = await fakeSsh()
    const { statuses, ups } = start({ ssh, port: remote.port })
    await vi.waitFor(() => {
      expect(ups()).toHaveLength(1)
    })
    expect(statuses[0]).toEqual({ kind: 'starting' })
    const up = ups()[0]
    if (up?.kind !== 'up') throw new Error('not up')
    expect(await roundTrip(up.port, 'hello')).toBe('hello')
  })

  it('starts ssh again on a new port after it is killed', async () => {
    const remote = await echoServer()
    const { ssh, pids } = await fakeSsh()
    const { statuses, ups } = start({
      ssh,
      port: remote.port,
      env: { FAKE_SSH_PIDS: pids },
    })
    await vi.waitFor(() => {
      expect(ups()).toHaveLength(1)
    })
    const first = Number((await readFile(pids, 'utf8')).trim())
    process.kill(first, 'SIGKILL')
    await vi.waitFor(() => {
      expect(ups()).toHaveLength(2)
    })
    expect(statuses).toContainEqual({
      kind: 'down',
      reason: 'ssh to test-box stopped (SIGKILL).',
      retryInMs: 20,
    })
    const again = ups()[1]
    if (again?.kind !== 'up') throw new Error('not up')
    expect(await roundTrip(again.port, 'again')).toBe('again')
  })

  it('fails with the named reason when the host asks for a password', async () => {
    const { ssh } = await fakeSsh()
    const { statuses, ups } = start({
      ssh,
      port: 8787,
      env: { FAKE_SSH_MODE: 'password' },
    })
    await vi.waitFor(() => {
      expect(statuses.some((status) => status.kind === 'down')).toBe(true)
    })
    expect(statuses.find((status) => status.kind === 'down')).toEqual({
      kind: 'down',
      reason: 'ssh to test-box asks for a password. Set up a key, or use an address.',
      retryInMs: 20,
    })
    expect(ups()).toEqual([])
  })

  it('says when ssh cannot start', async () => {
    const { dir } = await fakeSsh()
    const { statuses } = start({ ssh: join(dir, 'missing-ssh'), port: 8787 })
    await vi.waitFor(() => {
      const down = statuses.find((status) => status.kind === 'down')
      expect(down?.kind === 'down' && down.reason.startsWith('Could not start ssh: ')).toBe(true)
    })
  })

  it('stops ssh and does not start it again', async () => {
    const remote = await echoServer()
    const { ssh, pids } = await fakeSsh()
    const { forward, statuses, ups } = start({
      ssh,
      port: remote.port,
      env: { FAKE_SSH_PIDS: pids },
    })
    await vi.waitFor(() => {
      expect(ups()).toHaveLength(1)
    })
    const up = ups()[0]
    if (up?.kind !== 'up') throw new Error('not up')
    forward.stop()
    const seen = statuses.length
    await vi.waitFor(() => expect(roundTrip(up.port, 'x')).rejects.toThrow())
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(statuses).toHaveLength(seen)
    expect((await readFile(pids, 'utf8')).trim().split('\n')).toHaveLength(1)
  })
})
