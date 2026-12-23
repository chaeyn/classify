import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto'
import { noiseKeypairFromPrivate, type NoiseKeypair } from '@chaeyn/classify-protocol/connect'
import type { SecretBox, SettingsFile } from './config'

export type DeviceRegistry = {
  readonly deviceId: string
  readonly persistent: boolean
  readonly unsavedReason: string | null
  readonly publicKey: string
  readonly privateKey: KeyObject
  readonly noise: NoiseKeypair
  sign(text: string): string
}

type DeviceRegistryDeps = {
  file: SettingsFile
  secrets: SecretBox
  log?: (message: string) => void
  now?: () => number
}

type DeviceIdentity = {
  deviceId: string
  publicKeyPem: string
  privateKeyPem: string
  noisePrivateKeyPem: string
}

type StoredDevice = {
  version: 1
  deviceId: string
  publicKeyPem: string
  sealedPrivateKey: string
  noisePrivateKeyPem?: string
  createdAtMs: number
  tokens: Record<string, never>
}

type ParsedStored = {
  version: 1
  deviceId: string
  publicKeyPem: string
  sealedPrivateKey: string
  noisePrivateKeyPem: string | null
  createdAtMs: number
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function rawPublicKey(publicKeyPem: string): string {
  const jwk = createPublicKey(publicKeyPem).export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('not an Ed25519 public key')
  return jwk.x
}

function deviceIdOf(publicKeyPem: string): string {
  return createHash('sha256')
    .update(Buffer.from(rawPublicKey(publicKeyPem), 'base64url'))
    .digest('hex')
}

function createNoisePem(): string {
  return generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
}

function createIdentity(): DeviceIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' })
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  return {
    deviceId: deviceIdOf(publicKeyPem),
    publicKeyPem,
    privateKeyPem,
    noisePrivateKeyPem: createNoisePem(),
  }
}

function parseStoredDevice(value: unknown): ParsedStored | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    record.version !== 1 ||
    typeof record.deviceId !== 'string' ||
    typeof record.publicKeyPem !== 'string' ||
    typeof record.sealedPrivateKey !== 'string'
  ) {
    return null
  }
  return {
    version: 1,
    deviceId: record.deviceId,
    publicKeyPem: record.publicKeyPem,
    sealedPrivateKey: record.sealedPrivateKey,
    noisePrivateKeyPem:
      typeof record.noisePrivateKeyPem === 'string' ? record.noisePrivateKeyPem : null,
    createdAtMs: typeof record.createdAtMs === 'number' ? record.createdAtMs : 0,
  }
}

async function restore(
  deps: DeviceRegistryDeps,
): Promise<{ identity: DeviceIdentity; needsSave: boolean; createdAtMs: number } | null> {
  const text = deps.file.read()
  if (text === null) return null
  try {
    const stored = parseStoredDevice(JSON.parse(text))
    if (!stored || deviceIdOf(stored.publicKeyPem) !== stored.deviceId) {
      throw new Error('the file does not hold a valid device identity')
    }
    const { result: privateKeyPem } = await deps.secrets.decryptStringAsync(
      Buffer.from(stored.sealedPrivateKey, 'base64'),
    )
    let noisePrivateKeyPem =
      stored.noisePrivateKeyPem === null
        ? createNoisePem()
        : (await deps.secrets.decryptStringAsync(Buffer.from(stored.noisePrivateKeyPem, 'base64')))
            .result
    let needsSave = stored.noisePrivateKeyPem === null
    try {
      noiseOf(noisePrivateKeyPem)
    } catch {
      noisePrivateKeyPem = createNoisePem()
      needsSave = true
    }
    return {
      identity: {
        deviceId: stored.deviceId,
        publicKeyPem: stored.publicKeyPem,
        privateKeyPem,
        noisePrivateKeyPem,
      },
      needsSave,
      createdAtMs: stored.createdAtMs,
    }
  } catch (error) {
    deps.log?.(
      `the saved device identity could not be read (${messageOf(error)}), so Classify created a new one; pair it with Classify Server again`,
    )
    return null
  }
}

function noiseOf(privateKeyPem: string): NoiseKeypair {
  const key = createPrivateKey(privateKeyPem)
  const jwk = key.export({ format: 'jwk' })
  if (jwk.kty !== 'OKP' || jwk.crv !== 'X25519' || typeof jwk.d !== 'string') {
    throw new Error('not an X25519 private key')
  }
  return noiseKeypairFromPrivate(new Uint8Array(Buffer.from(jwk.d, 'base64url')))
}

function registry(identity: DeviceIdentity, unsavedReason: string | null): DeviceRegistry {
  return {
    deviceId: identity.deviceId,
    persistent: unsavedReason === null,
    unsavedReason,
    publicKey: rawPublicKey(identity.publicKeyPem),
    privateKey: createPrivateKey(identity.privateKeyPem),
    noise: noiseOf(identity.noisePrivateKeyPem),
    sign: (text) =>
      sign(null, Buffer.from(text, 'utf8'), identity.privateKeyPem).toString('base64url'),
  }
}

async function persist(
  deps: DeviceRegistryDeps,
  identity: DeviceIdentity,
  createdAtMs: number,
): Promise<void> {
  const stored: StoredDevice = {
    version: 1,
    deviceId: identity.deviceId,
    publicKeyPem: identity.publicKeyPem,
    sealedPrivateKey: (await deps.secrets.encryptStringAsync(identity.privateKeyPem)).toString(
      'base64',
    ),
    noisePrivateKeyPem: (
      await deps.secrets.encryptStringAsync(identity.noisePrivateKeyPem)
    ).toString('base64'),
    createdAtMs,
    tokens: {},
  }
  deps.file.write(`${JSON.stringify(stored, null, 2)}\n`)
}

export async function loadDeviceRegistry(deps: DeviceRegistryDeps): Promise<DeviceRegistry> {
  const available = await deps.secrets
    .isAsyncEncryptionAvailable()
    .then((ok) => (ok ? null : 'secure storage is unavailable'))
    .catch((error: unknown) => messageOf(error))
  if (available !== null) {
    deps.log?.(
      `${available}, so this device identity lasts until Classify quits and Classify Server asks to pair it again next time`,
    )
    return registry(createIdentity(), available)
  }
  const restored = await restore(deps)
  if (restored) {
    if (restored.needsSave) {
      try {
        await persist(deps, restored.identity, restored.createdAtMs)
      } catch (error) {
        const reason = `the device identity could not be saved: ${messageOf(error)}`
        deps.log?.(`${reason}, so it lasts until Classify quits`)
        return registry(restored.identity, reason)
      }
    }
    return registry(restored.identity, null)
  }

  const identity = createIdentity()
  try {
    await persist(deps, identity, (deps.now ?? Date.now)())
    return registry(identity, null)
  } catch (error) {
    const reason = `the device identity could not be saved: ${messageOf(error)}`
    deps.log?.(`${reason}, so it lasts until Classify quits`)
    return registry(identity, reason)
  }
}
