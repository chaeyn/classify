import { compareReleaseVersions, type Result } from '@chaeyn/classify-protocol'
import type { UpdateDevice, UpdateDeviceResult, UpdateRestart } from '../../shared/updater'

export type DeviceOutcome = Result<'devices.update'>['devices'][number]

export type ServerPeer = {
  version(): Promise<string | null>
  devices(): Promise<readonly UpdateDevice[]>
  update(version: string): Promise<void>
  updateDevices(version: string, device?: string): Promise<readonly DeviceOutcome[]>
}

/** What a row shows for one `devices.update` answer. A device that already runs the version has no row. */
export function deviceResultOf(outcome: DeviceOutcome): UpdateDeviceResult | null {
  switch (outcome.state) {
    case 'current':
      return null
    case 'started':
      return { state: 'updating' }
    case 'busy':
      return { state: 'busy', workers: outcome.workers ?? 0 }
    case 'queued':
      return { state: 'queued' }
    case 'old':
      return { state: 'old' }
    case 'failed':
      return { state: 'failed', message: outcome.message ?? '' }
  }
}

const SERVER_RETURN_MS = 3 * 60 * 1000
export const SERVER_POLL_MS = 2000
export const DEVICES_RETURN_MS = 3 * 60 * 1000

export type JointClock = {
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

export const realClock: JointClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

export async function updateServerTo(
  peer: ServerPeer,
  target: string,
  clock: JointClock = realClock,
): Promise<UpdateRestart> {
  const before = await peer.version().catch(() => null)
  if (before === null) return { ok: true }
  const order = compareReleaseVersions(before, target)
  if (order === null) return { ok: false, message: `Classify Server reported ${before}.` }
  if (order >= 0) return { ok: true }
  try {
    await peer.update(target)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `Classify Server did not update. ${sentence(reason)}` }
  }
  const deadline = clock.now() + SERVER_RETURN_MS
  while (clock.now() < deadline) {
    await clock.sleep(SERVER_POLL_MS)
    const now = await peer.version().catch(() => null)
    if (now === target) return { ok: true }
  }
  return {
    ok: false,
    message: `Classify Server did not come back on ${target}, so it keeps ${before}.`,
  }
}

function sentence(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 'The server gave no reason.'
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}
