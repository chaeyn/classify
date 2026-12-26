import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CLOUDFLARE_ACCESS_ENV_NAMES,
  CLOUDFLARE_ACCESS_FILE,
  joinEnvironment,
  normalizeCloudflareAccess,
  stripCloudflareAccessEnv,
  syncCloudflareAccessFile,
} from './access'

const ACCESS = { clientId: 'cf-id.access', clientSecret: 'synthetic-access-secret' }
const TEXT = '{\n  "clientId": "cf-id.access",\n  "clientSecret": "synthetic-access-secret"\n}\n'

let root: string
let dataDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mac-access-'))
  dataDir = join(root, '.maru')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('joinEnvironment', () => {
  const stale = {
    PATH: '/usr/bin:/bin',
    CLASSIFY_CF_ACCESS_CLIENT_ID: 'stale-classify-id',
    CLASSIFY_CF_ACCESS_CLIENT_SECRET: 'stale-classify-secret',
    MARU_CF_ACCESS_CLIENT_ID: 'stale-maru-id',
    MARU_CF_ACCESS_CLIENT_SECRET: 'stale-maru-secret',
  }

  it('sets CLASSIFY_CF_ACCESS_* and removes every stale Access key', () => {
    expect(joinEnvironment(stale, ACCESS)).toEqual({
      PATH: '/usr/bin:/bin',
      CLASSIFY_CF_ACCESS_CLIENT_ID: ACCESS.clientId,
      CLASSIFY_CF_ACCESS_CLIENT_SECRET: ACCESS.clientSecret,
    })
    expect(stale.CLASSIFY_CF_ACCESS_CLIENT_ID).toBe('stale-classify-id')
  })

  it('removes every Access key when credentials are unset or partial', () => {
    expect(joinEnvironment(stale, undefined)).toEqual({ PATH: '/usr/bin:/bin' })
    expect(joinEnvironment(stale, { clientId: 'only-id.access', clientSecret: '   ' })).toEqual({
      PATH: '/usr/bin:/bin',
    })
    expect(
      joinEnvironment(stale, { clientId: 'cf-id.access', clientSecret: 'secret\r\nX: 1' }),
    ).toEqual({ PATH: '/usr/bin:/bin' })
  })

  it('strips Access keys without changing the input environment', () => {
    const stripped = stripCloudflareAccessEnv(stale)
    expect(stripped).toEqual({ PATH: '/usr/bin:/bin' })
    for (const key of CLOUDFLARE_ACCESS_ENV_NAMES) expect(stale[key]).toBeDefined()
  })
})

describe('normalizeCloudflareAccess', () => {
  it('trims a complete pair and rejects partial or header-injecting values', () => {
    expect(normalizeCloudflareAccess({ clientId: ' id ', clientSecret: ' secret ' })).toEqual({
      clientId: 'id',
      clientSecret: 'secret',
    })
    expect(normalizeCloudflareAccess({ clientId: 'id', clientSecret: '' })).toBeUndefined()
    expect(normalizeCloudflareAccess({ clientId: '', clientSecret: 'secret' })).toBeUndefined()
    expect(
      normalizeCloudflareAccess({ clientId: 'id\r\nX: 1', clientSecret: 'secret' }),
    ).toBeUndefined()
    expect(normalizeCloudflareAccess(undefined)).toBeUndefined()
  })
})

describe('syncCloudflareAccessFile', () => {
  it('writes the 0600 credential file with exact JSON in a private data directory', async () => {
    expect(await syncCloudflareAccessFile(dataDir, ACCESS)).toBe(true)
    const file = join(dataDir, CLOUDFLARE_ACCESS_FILE)
    expect(await readFile(file, 'utf8')).toBe(TEXT)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(dataDir)).mode & 0o777).toBe(0o700)
    expect(await syncCloudflareAccessFile(dataDir, ACCESS)).toBe(false)
  })

  it('replaces the file on rotation and deletes it when cleared', async () => {
    await syncCloudflareAccessFile(dataDir, ACCESS)
    const rotated = { clientId: 'rotated-id.access', clientSecret: 'rotated-secret' }
    expect(await syncCloudflareAccessFile(dataDir, rotated)).toBe(true)
    const file = join(dataDir, CLOUDFLARE_ACCESS_FILE)
    expect(await readFile(file, 'utf8')).toBe(
      '{\n  "clientId": "rotated-id.access",\n  "clientSecret": "rotated-secret"\n}\n',
    )
    expect(await syncCloudflareAccessFile(dataDir, undefined)).toBe(true)
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
    expect(await syncCloudflareAccessFile(dataDir, undefined)).toBe(false)
  })

  it('removes stale credentials when a partial pair is supplied or the file is corrupt', async () => {
    await syncCloudflareAccessFile(dataDir, ACCESS)
    const file = join(dataDir, CLOUDFLARE_ACCESS_FILE)
    expect(await syncCloudflareAccessFile(dataDir, { clientId: 'id', clientSecret: '' })).toBe(true)
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
    await writeFile(file, '{not json', { mode: 0o600 })
    expect(await syncCloudflareAccessFile(dataDir, ACCESS)).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(TEXT)
  })

  it('does nothing when there is no file to clear', async () => {
    expect(await syncCloudflareAccessFile(dataDir, undefined)).toBe(false)
  })
})
