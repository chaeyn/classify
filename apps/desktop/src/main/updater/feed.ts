import { compareReleaseVersions, parseReleaseVersion } from '@chaeyn/classify-protocol'
import { UPDATE_GATE_HIDDEN, type UpdateGate } from '../../shared/updater'

export type SupportManifest = {
  readonly latest: string
  readonly minSupported: string
  readonly text: string
}

export function parseSupportManifest(value: unknown): SupportManifest | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as { latest?: unknown; minSupported?: unknown; notes?: unknown }
  if (typeof raw.latest !== 'string' || typeof raw.minSupported !== 'string') return null
  if (!parseReleaseVersion(raw.latest) || !parseReleaseVersion(raw.minSupported)) return null
  if ('notes' in raw && raw.notes !== undefined && typeof raw.notes !== 'string') return null
  return {
    latest: raw.latest,
    minSupported: raw.minSupported,
    text: typeof raw.notes === 'string' ? raw.notes : '',
  }
}

export function notesForVersion(current: string, manifest: SupportManifest | null): string {
  if (!manifest || compareReleaseVersions(current, manifest.latest) !== 0) return ''
  return manifest.text.trim()
}

export function decideFeed(current: string, manifest: SupportManifest | null): UpdateGate {
  if (!manifest) return UPDATE_GATE_HIDDEN
  const floorVsLatest = compareReleaseVersions(manifest.minSupported, manifest.latest)
  if (floorVsLatest === null || floorVsLatest > 0) return UPDATE_GATE_HIDDEN
  const vsFloor = compareReleaseVersions(current, manifest.minSupported)
  const vsLatest = compareReleaseVersions(current, manifest.latest)
  if (vsFloor === null || vsLatest === null) return UPDATE_GATE_HIDDEN
  if (vsFloor < 0) return { kind: 'forced', latest: manifest.latest, text: manifest.text }
  if (vsLatest < 0) return { kind: 'optional', latest: manifest.latest, text: manifest.text }
  return UPDATE_GATE_HIDDEN
}

export async function readSupportManifest(feedUrl: string): Promise<SupportManifest | null> {
  try {
    const root = feedUrl.replace(/\/$/, '')
    const response = await fetch(`${root}/support.json`, { cache: 'no-store' })
    if (!response.ok) return null
    return parseSupportManifest(await response.json())
  } catch {
    return null
  }
}
