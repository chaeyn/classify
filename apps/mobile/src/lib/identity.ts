import { ed25519 } from '@noble/curves/ed25519.js';
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { fromBase64url, toBase64url, utf8 } from './base64url';

const SECRET_KEY = 'maru.device.secretKey';
const PAIRING = 'maru.pairing';

export type Pairing = {

  url: string;

  device: string;

  name?: string;

  headers?: Record<string, string>;
};

export type Identity = {
  publicKey: string;
  sign: (text: string) => string;
};

let cached: Identity | null = null;

export async function loadIdentity(): Promise<Identity> {
  if (cached) return cached;
  let stored = await SecureStore.getItemAsync(SECRET_KEY);
  if (!stored) {
    stored = toBase64url(getRandomBytes(32));
    await SecureStore.setItemAsync(SECRET_KEY, stored, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  }
  const secretKey = fromBase64url(stored);
  const publicKey = toBase64url(ed25519.getPublicKey(secretKey));
  cached = {
    publicKey,
    sign: (text) => toBase64url(ed25519.sign(utf8(text), secretKey)),
  };
  return cached;
}

export async function loadPairing(): Promise<Pairing | null> {
  const raw = await SecureStore.getItemAsync(PAIRING);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Pairing;
  } catch {
    return null;
  }
}

export async function savePairing(pairing: Pairing): Promise<void> {
  await SecureStore.setItemAsync(PAIRING, JSON.stringify(pairing), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

export async function clearPairing(): Promise<void> {
  await SecureStore.deleteItemAsync(PAIRING);
}

export async function clearIdentity(): Promise<void> {
  cached = null;
  await SecureStore.deleteItemAsync(SECRET_KEY);
}
