import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'

export type TestDevice = { publicKey: string; privateKey: KeyObject; sign(text: string): string }

export function testDevice(): TestDevice {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' })
  return {
    publicKey: jwk.x ?? '',
    privateKey,
    sign: (text) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}
