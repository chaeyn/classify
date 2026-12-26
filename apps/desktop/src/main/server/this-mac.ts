import { createPrivateKey } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Device } from '@chaeyn/classify-protocol'
import { isLoopbackUrl, type ClassifyServerReach } from '../../shared/connection'
import type { ServerThisMac } from '../../shared/server-connectors'
import { resolveServerDataDir } from '../mac-server/data-dir'

export type ThisMacPlace = {
  platform: NodeJS.Platform
  reach(): ClassifyServerReach | null
  joinedDevice(): Promise<string | null>
}

export async function findThisMac(
  place: ThisMacPlace,
  devices: readonly Device[],
): Promise<ServerThisMac | null> {
  if (place.platform !== 'darwin') return null
  const live = devices.filter((device) => !device.revoked)
  const joined = await place.joinedDevice().catch(() => null)
  const mine = live.find((device) => device.kind === 'joined' && device.id === joined)
  if (mine) return { device: mine.id, name: mine.name }
  const reach = place.reach()
  if (reach?.kind !== 'address' || !isLoopbackUrl(reach.url)) return null
  const primary = live.find((device) => device.kind === 'primary')
  return primary ? { device: primary.id, name: primary.name } : null
}

export type JoinRecordView = {
  readonly device: string
  readonly primary: string
  readonly reach: ClassifyServerReach | null
  readonly keyMatches: boolean
}

function joinReach(raw: unknown): ClassifyServerReach | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { kind, url, host, port, server, publicKey, relays } = raw as Record<string, unknown>
  if (kind === 'address' && typeof url === 'string') return { kind, url }
  if (kind === 'ssh' && typeof host === 'string' && typeof port === 'number') {
    return { kind, host, port }
  }
  if (
    kind === 'key' &&
    typeof server === 'string' &&
    typeof publicKey === 'string' &&
    Array.isArray(relays)
  ) {
    return {
      kind,
      server,
      publicKey,
      relays: relays.filter((relay): relay is string => typeof relay === 'string'),
    }
  }
  return null
}

export function readJoinRecord(
  env: NodeJS.ProcessEnv,
  home: string = homedir(),
): () => Promise<JoinRecordView | null> {
  return async () => {
    const root = resolveServerDataDir(env, home)
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(root, 'join.json'), 'utf8'))
    } catch {
      return null
    }
    if (typeof parsed !== 'object' || parsed === null) return null
    const { device, primary, reach, reaches, publicKey } = parsed as Record<string, unknown>
    if (typeof device !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(device)) {
      return null
    }
    return {
      device,
      primary: typeof primary === 'string' ? primary : '',
      reach:
        joinReach(reach) ??
        (Array.isArray(reaches)
          ? (reaches.map((entry) => joinReach(entry)).find((entry) => entry !== null) ?? null)
          : null),
      keyMatches: typeof publicKey !== 'string' || (await deviceKeyOf(root)) === publicKey,
    }
  }
}

async function deviceKeyOf(root: string): Promise<string | null> {
  try {
    const key = createPrivateKey(await readFile(join(root, 'device.key'), 'utf8'))
    const { x } = key.export({ format: 'jwk' })
    return key.asymmetricKeyType === 'ed25519' && typeof x === 'string' ? x : null
  } catch {
    return null
  }
}

export function joinRecordDevice(
  env: NodeJS.ProcessEnv,
  home: string = homedir(),
): () => Promise<string | null> {
  const read = readJoinRecord(env, home)
  return async () => (await read())?.device ?? null
}
