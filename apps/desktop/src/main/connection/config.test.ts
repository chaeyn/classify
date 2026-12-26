import { describe, expect, it } from 'vitest'
import {
  boundedSecrets,
  cloudflareAccessHeaders,
  loadCloudflareAccess,
  type SecretBox,
} from './config'

const CF_ID = 'cf-client-id.access'
const CF_SECRET = 'cf-client-secret-value'

function fakeSecrets(available = true): SecretBox {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plain) => Buffer.from(`sealed:${[...plain].reverse().join('')}`),
    decryptStringAsync: async (sealed) => {
      const text = sealed.toString()
      if (!text.startsWith('sealed:')) throw new Error('not sealed here')
      return { result: [...text.replace(/^sealed:/, '')].reverse().join('') }
    },
  }
}

const seal = (plain: string) =>
  Buffer.from(`sealed:${[...plain].reverse().join('')}`).toString('base64')

const file = (text: string | null) => ({ read: () => text, write: () => undefined })

const saved = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, url: 'wss://classify.example.com', token: null, ...fields })

describe('loadCloudflareAccess', () => {
  it('reads the sealed service token saved with the old connection settings', async () => {
    const access = await loadCloudflareAccess({
      file: file(saved({ cfAccessClientId: seal(CF_ID), cfAccessClientSecret: seal(CF_SECRET) })),
      secrets: fakeSecrets(),
      env: { MARU_CF_ACCESS_CLIENT_ID: 'env-id', MARU_CF_ACCESS_CLIENT_SECRET: 'env-secret' },
    })
    expect(access).toEqual({ clientId: CF_ID, clientSecret: CF_SECRET })
  })

  it('uses the environment when nothing is saved', async () => {
    const env = { MARU_CF_ACCESS_CLIENT_ID: ' env-id ', MARU_CF_ACCESS_CLIENT_SECRET: 'env-secret' }
    for (const text of [null, saved({}), '{not json']) {
      expect(
        await loadCloudflareAccess({
          file: file(text),
          secrets: fakeSecrets(),
          env,
          log: () => undefined,
        }),
      ).toEqual({ clientId: 'env-id', clientSecret: 'env-secret' })
    }
    expect(
      await loadCloudflareAccess({
        file: file(null),
        secrets: fakeSecrets(),
        env: { MARU_CF_ACCESS_CLIENT_ID: 'env-id' },
      }),
    ).toBeUndefined()
  })

  it('prefers CLASSIFY_CF_ACCESS_* over the MARU aliases and ignores a partial pair', async () => {
    expect(
      await loadCloudflareAccess({
        file: file(null),
        secrets: fakeSecrets(),
        env: {
          CLASSIFY_CF_ACCESS_CLIENT_ID: ' classify-id ',
          CLASSIFY_CF_ACCESS_CLIENT_SECRET: 'classify-secret',
          MARU_CF_ACCESS_CLIENT_ID: 'maru-id',
          MARU_CF_ACCESS_CLIENT_SECRET: 'maru-secret',
        },
      }),
    ).toEqual({ clientId: 'classify-id', clientSecret: 'classify-secret' })
    expect(
      await loadCloudflareAccess({
        file: file(null),
        secrets: fakeSecrets(),
        env: {
          CLASSIFY_CF_ACCESS_CLIENT_ID: 'classify-id',
          MARU_CF_ACCESS_CLIENT_ID: 'maru-id',
          MARU_CF_ACCESS_CLIENT_SECRET: 'maru-secret',
        },
      }),
    ).toBeUndefined()
    expect(
      await loadCloudflareAccess({
        file: file(null),
        secrets: fakeSecrets(),
        env: {
          CLASSIFY_CF_ACCESS_CLIENT_ID: '  ',
          MARU_CF_ACCESS_CLIENT_ID: 'maru-id',
          MARU_CF_ACCESS_CLIENT_SECRET: 'maru-secret',
        },
      }),
    ).toEqual({ clientId: 'maru-id', clientSecret: 'maru-secret' })
  })

  it('has no token when a saved half is missing, cannot be decrypted, or storage is off', async () => {
    const logs: string[] = []
    const log = (message: string) => logs.push(message)
    const env = {}
    expect(
      await loadCloudflareAccess({
        file: file(saved({ cfAccessClientId: seal(CF_ID) })),
        secrets: fakeSecrets(),
        env,
      }),
    ).toBeUndefined()
    expect(
      await loadCloudflareAccess({
        file: file(saved({ cfAccessClientId: 'garbage', cfAccessClientSecret: seal(CF_SECRET) })),
        secrets: fakeSecrets(),
        env,
        log,
      }),
    ).toBeUndefined()
    expect(
      await loadCloudflareAccess({
        file: file(saved({ cfAccessClientId: seal(CF_ID), cfAccessClientSecret: seal(CF_SECRET) })),
        secrets: fakeSecrets(false),
        env,
        log,
      }),
    ).toBeUndefined()
    expect(logs).toHaveLength(2)
  })

  it('recovers cleanly on Keychain decrypt failure or timeout without logging ciphertext', async () => {
    const logs: string[] = []
    const sealedId = seal(CF_ID)
    const sealedSecret = seal(CF_SECRET)
    const decryptFailure = await loadCloudflareAccess({
      file: file(saved({ cfAccessClientId: sealedId, cfAccessClientSecret: sealedSecret })),
      secrets: {
        ...fakeSecrets(),
        decryptStringAsync: () => Promise.reject(new Error('keychain item unavailable')),
      },
      env: {},
      log: (message) => logs.push(message),
    })
    expect(decryptFailure).toBeUndefined()
    expect(logs.length).toBeGreaterThan(0)
    for (const line of logs) {
      expect(line).not.toContain(sealedId)
      expect(line).not.toContain(sealedSecret)
      expect(line).not.toContain(CF_ID)
      expect(line).not.toContain(CF_SECRET)
    }

    const timeoutLogs: string[] = []
    const timedOut = await loadCloudflareAccess({
      file: file(saved({ cfAccessClientId: sealedId, cfAccessClientSecret: sealedSecret })),
      secrets: boundedSecrets(
        {
          ...fakeSecrets(),
          decryptStringAsync: () => new Promise<never>(() => undefined),
        },
        20,
      ),
      env: {},
      log: (message) => timeoutLogs.push(message),
    })
    expect(timedOut).toBeUndefined()
    expect(timeoutLogs.length).toBeGreaterThan(0)
  })
})

describe('cloudflareAccessHeaders', () => {
  const access = { clientId: CF_ID, clientSecret: CF_SECRET }

  it('sends the service token only to a remote wss address', () => {
    expect(cloudflareAccessHeaders('wss://classify.example.com', access)).toEqual({
      'CF-Access-Client-Id': CF_ID,
      'CF-Access-Client-Secret': CF_SECRET,
    })
    expect(cloudflareAccessHeaders('ws://classify.example.com', access)).toBeUndefined()
    expect(cloudflareAccessHeaders('wss://127.0.0.1:8443', access)).toBeUndefined()
    expect(cloudflareAccessHeaders('wss://localhost', access)).toBeUndefined()
    expect(cloudflareAccessHeaders('not a url', access)).toBeUndefined()
    expect(cloudflareAccessHeaders('wss://classify.example.com', undefined)).toBeUndefined()
  })
})
