import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Device } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { findThisMac, joinRecordDevice, readJoinRecord, type ThisMacPlace } from './this-mac'

const AT = '2026-11-02T03:04:05.000Z'
const capacity = { cores: 8, load: 0, totalMemory: 1, freeMemory: 1, workers: 0, reportedAt: AT }
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function device(id: string, kind: 'primary' | 'joined' | 'client', revoked = false): Device {
  return {
    id,
    kind,
    name: `${id}-name`,
    pairedAt: AT,
    lastSeenAt: AT,
    revoked,
    state: 'online',
    capacity,
  } as Device
}

function place(change: Partial<ThisMacPlace> = {}): ThisMacPlace {
  return {
    platform: 'darwin',
    reach: () => ({ kind: 'address', url: 'https://server.example.com' }),
    joinedDevice: async () => null,
    ...change,
  }
}

const DEVICES = [
  device('dev-server', 'primary'),
  device('dev-mac', 'joined'),
  device('dev-app', 'client'),
]

describe('this Mac for iCloud', () => {
  it('is the joined device recorded on this Mac', async () => {
    expect(await findThisMac(place({ joinedDevice: async () => 'dev-mac' }), DEVICES)).toEqual({
      device: 'dev-mac',
      name: 'dev-mac-name',
    })
  })

  it('is the primary when the app talks to a server on this Mac', async () => {
    const local = place({ reach: () => ({ kind: 'address', url: 'http://127.0.0.1:7319' }) })
    expect(await findThisMac(local, DEVICES)).toEqual({
      device: 'dev-server',
      name: 'dev-server-name',
    })
  })

  it('is nothing off a Mac, for a remote server without a join here, or for a revoked device', async () => {
    expect(
      await findThisMac(place({ platform: 'linux', joinedDevice: async () => 'dev-mac' }), DEVICES),
    ).toBeNull()
    expect(await findThisMac(place(), DEVICES)).toBeNull()
    const revoked = [device('dev-mac', 'joined', true)]
    expect(await findThisMac(place({ joinedDevice: async () => 'dev-mac' }), revoked)).toBeNull()
    expect(await findThisMac(place({ joinedDevice: async () => 'dev-app' }), DEVICES)).toBeNull()
  })

  it('reads the device id from the join record under MARU_HOME', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classify-this-mac-'))
    dirs.push(root)
    expect(await joinRecordDevice({ MARU_HOME: root })()).toBeNull()
    writeFileSync(
      join(root, 'join.json'),
      JSON.stringify({ primary: 'https://server.example.com', device: 'dev-mac' }),
    )
    expect(await joinRecordDevice({ MARU_HOME: root })()).toBe('dev-mac')
    writeFileSync(join(root, 'join.json'), '{"device": "../bad"}')
    expect(await joinRecordDevice({ MARU_HOME: root })()).toBeNull()
  })

  it('reads the primary and the ssh reach from the join record', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classify-this-mac-'))
    dirs.push(root)
    writeFileSync(
      join(root, 'join.json'),
      JSON.stringify({
        primary: 'ws://127.0.0.1:41234',
        device: 'dev-mac',
        reach: { kind: 'ssh', host: 'test-box', port: 8787 },
      }),
    )
    expect(await readJoinRecord({ MARU_HOME: root })()).toEqual({
      device: 'dev-mac',
      primary: 'ws://127.0.0.1:41234',
      reach: { kind: 'ssh', host: 'test-box', port: 8787 },
      keyMatches: true,
    })
  })

  it('tells whether device.key holds the key that join.json names', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classify-this-mac-'))
    dirs.push(root)
    const key = (): { pem: string; publicKey: string } => {
      const pair = generateKeyPairSync('ed25519')
      return {
        pem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
        publicKey: pair.publicKey.export({ format: 'jwk' }).x ?? '',
      }
    }
    const first = key()
    const second = key()
    const record = {
      primary: 'ssh:test-box:8787',
      device: 'dev-mac',
      publicKey: first.publicKey,
      lastSeq: 3,
    }
    writeFileSync(join(root, 'join.json'), JSON.stringify(record))
    const read = readJoinRecord({ MARU_HOME: root })

    expect(await read()).toMatchObject({ device: 'dev-mac', keyMatches: false })
    writeFileSync(join(root, 'device.key'), first.pem)
    expect(await read()).toMatchObject({ keyMatches: true })
    writeFileSync(join(root, 'device.key'), second.pem)
    expect(await read()).toMatchObject({ keyMatches: false })
  })
})
