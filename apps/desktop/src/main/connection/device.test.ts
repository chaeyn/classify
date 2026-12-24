import { createPublicKey, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { SecretBox, SettingsFile } from './config'
import { boundedSecrets } from './config'
import { loadDeviceRegistry } from './device'

const xor = (bytes: Uint8Array) => Buffer.from(bytes.map((byte) => byte ^ 0x5a))

function secretBox(overrides: Partial<SecretBox> = {}): SecretBox {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) => xor(Buffer.from(plain)),
    decryptStringAsync: async (sealed) => ({ result: xor(sealed).toString() }),
    ...overrides,
  }
}

function memoryFile(initial: string | null = null) {
  let text = initial
  let writes = 0
  const file: SettingsFile = {
    read: () => text,
    write: (next) => {
      writes += 1
      text = next
    },
  }
  return { file, text: () => text, writes: () => writes }
}

describe('device registry', () => {
  it('creates one Ed25519 identity and returns it again after a restart', async () => {
    const disk = memoryFile()
    const first = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const second = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })

    expect(first.persistent).toBe(true)
    expect(second.deviceId).toBe(first.deviceId)
    expect(second.publicKey).toBe(first.publicKey)
    const publicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: first.publicKey },
      format: 'jwk',
    })
    expect(publicKey.asymmetricKeyType).toBe('ed25519')
    const signature = second.sign('v3|payload')
    expect(
      verify(null, Buffer.from('v3|payload'), publicKey, Buffer.from(signature, 'base64url')),
    ).toBe(true)
  })

  it('keeps the X25519 Noise key across restarts', async () => {
    const disk = memoryFile()
    const first = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const second = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })

    expect(Buffer.from(second.noise.publicKey).toString('base64url')).toBe(
      Buffer.from(first.noise.publicKey).toString('base64url'),
    )
    expect(second.privateKey.asymmetricKeyType).toBe('ed25519')
  })

  it('never writes the private key in plain text', async () => {
    const disk = memoryFile()
    const registry = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const text = disk.text() ?? ''
    expect(text).toContain(registry.deviceId)
    expect(text).not.toContain('PRIVATE KEY')
  })

  it('reads an identity saved with saved device tokens', async () => {
    const disk = memoryFile()
    const saved = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const stored = JSON.parse(disk.text() ?? '{}') as Record<string, unknown>
    disk.file.write(
      JSON.stringify({
        ...stored,
        tokens: { 'wss://classify.example.com': { operator: { sealedToken: 'x', scopes: [] } } },
      }),
    )

    const reloaded = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    expect(reloaded.deviceId).toBe(saved.deviceId)
  })

  it('keeps the identity in memory and writes nothing without secure storage', async () => {
    const disk = memoryFile()
    const logs: string[] = []
    const registry = await loadDeviceRegistry({
      file: disk.file,
      secrets: secretBox({ isAsyncEncryptionAvailable: async () => false }),
      log: (message) => logs.push(message),
    })

    expect(registry.persistent).toBe(false)
    expect(registry.unsavedReason).toBe('secure storage is unavailable')
    expect(registry.deviceId).toMatch(/^[0-9a-f]{64}$/)
    expect(disk.writes()).toBe(0)
    expect(logs).toEqual([expect.stringContaining('secure storage is unavailable')])
  })

  it('creates a new identity when the saved key no longer decrypts without logging ciphertext', async () => {
    const disk = memoryFile()
    const original = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const storedBefore = JSON.parse(disk.text() ?? '{}') as {
      sealedPrivateKey: string
      noisePrivateKeyPem: string
    }
    const logs: string[] = []

    const replaced = await loadDeviceRegistry({
      file: disk.file,
      secrets: secretBox({
        decryptStringAsync: () => Promise.reject(new Error('keychain changed')),
      }),
      log: (message) => logs.push(message),
    })

    expect(replaced.persistent).toBe(true)
    expect(replaced.deviceId).not.toBe(original.deviceId)
    expect(disk.text()).toContain(replaced.deviceId)
    expect(disk.text()).not.toContain('PRIVATE KEY')
    expect(logs).toEqual([expect.stringContaining('pair it with Classify Server again')])
    expect(logs[0]).not.toContain(storedBefore.sealedPrivateKey)
    expect(logs[0]).not.toContain(storedBefore.noisePrivateKeyPem)
  })

  it('recovers cleanly when decryptStringAsync times out under boundedSecrets', async () => {
    const disk = memoryFile()
    const original = await loadDeviceRegistry({ file: disk.file, secrets: secretBox() })
    const logs: string[] = []
    const replaced = await loadDeviceRegistry({
      file: disk.file,
      secrets: boundedSecrets(
        secretBox({ decryptStringAsync: () => new Promise<never>(() => undefined) }),
        20,
      ),
      log: (message) => logs.push(message),
    })

    expect(replaced.persistent).toBe(true)
    expect(replaced.deviceId).not.toBe(original.deviceId)
    expect(logs).toEqual([expect.stringContaining('did not answer within')])
  })

  it('creates a new identity when the saved file is not a device identity', async () => {
    const disk = memoryFile('{"version":1,"deviceId":"not-a-hash"}')
    const registry = await loadDeviceRegistry({
      file: disk.file,
      secrets: secretBox(),
      log: () => undefined,
    })

    expect(registry.deviceId).toMatch(/^[0-9a-f]{64}$/)
    expect(disk.text()).toContain(registry.deviceId)
  })

  it('gives up on a Keychain that never answers and says so, instead of hanging startup', async () => {
    const disk = memoryFile()
    const pending = () => new Promise<never>(() => undefined)
    const registry = await loadDeviceRegistry({
      file: disk.file,
      secrets: boundedSecrets(
        secretBox({ isAsyncEncryptionAvailable: pending, encryptStringAsync: pending }),
        20,
      ),
      log: () => undefined,
    })

    expect(registry.persistent).toBe(false)
    expect(registry.unsavedReason).toMatch(/did not answer within/)
    expect(disk.writes()).toBe(0)
  })

  it('reports a Keychain refusal as the reason the identity is not saved', async () => {
    const disk = memoryFile()
    const registry = await loadDeviceRegistry({
      file: disk.file,
      secrets: secretBox({
        encryptStringAsync: () => Promise.reject(new Error('User denied Keychain access')),
      }),
      log: () => undefined,
    })

    expect(registry.persistent).toBe(false)
    expect(registry.unsavedReason).toContain('User denied Keychain access')
  })
})
