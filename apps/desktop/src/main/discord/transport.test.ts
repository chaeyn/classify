import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFrameDecoder, encodeFrame, OP_HANDSHAKE } from './frame'
import { connectIpcSocket } from './transport'

const dirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) server.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('connectIpcSocket', () => {
  it('writes a frame on a local socket', async () => {
    if (process.platform === 'win32') return
    const dir = await mkdtemp(join(tmpdir(), 'classify-discord-'))
    dirs.push(dir)
    const file = join(dir, 'ipc.sock')
    const received: Buffer[] = []
    let onData: (() => void) | null = null
    const server = createServer((socket) => {
      socket.on('data', (chunk) => {
        received.push(Buffer.from(chunk))
        onData?.()
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(file, () => resolve()))

    const socket = await connectIpcSocket(file)
    const arrived = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for a frame')), 1000)
      onData = () => {
        if (Buffer.concat(received).length < 8) return
        clearTimeout(timer)
        resolve()
      }
    })
    socket.write(encodeFrame(OP_HANDSHAKE, { v: 1, client_id: 'app' }))
    await arrived
    socket.end()

    expect(createFrameDecoder()(Buffer.concat(received))).toEqual([
      { op: OP_HANDSHAKE, payload: { v: 1, client_id: 'app' } },
    ])
  })
})
