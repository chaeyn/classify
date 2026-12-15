import { maruServerUrlError, sshHostError } from './connection'
import { t } from './i18n'
import type { GetStartedOutcome, GetStartedPrefs } from './get-started'
import type { LocationId } from './runs'
import type { SetupProbeResult, SetupToolRow, ToolId } from './required-tools'

export const SETUP_CHANNELS = {
  snapshot: 'setup:snapshot',
  install: 'setup:install',
  dismiss: 'setup:dismiss',
  copy: 'setup:copy',
  serverInstall: 'setup:server-install',
  serverCancel: 'setup:server-cancel',
  serverProgress: 'setup:server-progress',
  place: 'setup:place',
  placeCancel: 'setup:place-cancel',
  placeEvent: 'setup:place-event',
  placeHosts: 'setup:place-hosts',
  getStarted: 'setup:get-started',
  closeGetStarted: 'setup:close-get-started',
  reopenGetStarted: 'setup:reopen-get-started',
} as const

export interface SetupServerView {
  readonly installed: boolean
  readonly version: string | null
}

export interface SetupLocationView {
  readonly location: LocationId
  readonly label: string
  readonly probe: SetupProbeResult
  readonly rows: readonly SetupToolRowView[]
  readonly server: SetupServerView
}

export interface SetupToolRowView {
  readonly id: ToolId
  readonly label: string
  readonly why: string
  readonly level: 'required' | 'optional'
  readonly present: boolean
  readonly command: string | null
  readonly needsHomebrew: boolean
}

export interface SetupSnapshot {
  readonly locations: readonly SetupLocationView[]
  readonly homebrewInstallCommand: string
  readonly openOnLaunch: boolean
  readonly pairedServer: string | null
}

export type SetupInstallResult =
  { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly reason: string }

export interface SetupInstallInput {
  readonly location: LocationId
  readonly command: string
}

export type ServerInstallOutcome =
  | { readonly kind: 'paired'; readonly url: string; readonly installed: boolean }
  | { readonly kind: 'already-paired'; readonly url: string; readonly installed: boolean }
  | { readonly kind: 'installed-remote'; readonly label: string; readonly installed: boolean }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'cancelled' }

interface SetupServerApi {
  installServer(location: LocationId): Promise<ServerInstallOutcome>
  cancelServerInstall(): Promise<void>
  onServerInstallProgress(listener: (line: string) => void): () => void
}

export type ServerPlace =
  | { readonly kind: 'local' }
  | { readonly kind: 'ssh'; readonly host: string }
  | { readonly kind: 'address'; readonly url: string; readonly code: string }

export const PLACE_STAGES = ['check', 'install', 'start', 'connect'] as const

export type PlaceStage = (typeof PLACE_STAGES)[number]

export function placeStages(place: ServerPlace): readonly PlaceStage[] {
  return place.kind === 'address' ? ['check', 'connect'] : PLACE_STAGES
}

export type PlaceEvent =
  | { readonly kind: 'stage'; readonly stage: PlaceStage }
  | { readonly kind: 'line'; readonly stage: PlaceStage; readonly line: string }
  | { readonly kind: 'note'; readonly text: string }

export type PlaceOutcome =
  | { readonly kind: 'connected' }
  | { readonly kind: 'failed'; readonly stage: PlaceStage; readonly reason: string }
  | { readonly kind: 'cancelled' }

export function placeError(place: ServerPlace): string | null {
  if (place.kind === 'ssh') return sshHostError(place.host)
  if (place.kind === 'address') {
    return (
      maruServerUrlError(place.url) ??
      (place.code === '' ? t('system.setup.pairingCodeEmpty') : null)
    )
  }
  return null
}

export function parseServerPlace(raw: unknown): ServerPlace | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { kind, host, url, code } = raw as Record<string, unknown>
  if (kind === 'local') return { kind }
  if (kind === 'ssh' && typeof host === 'string') return { kind, host: host.trim() }
  if (kind === 'address' && typeof url === 'string' && typeof code === 'string') {
    return { kind, url: url.trim(), code: code.trim() }
  }
  return null
}

export function isPlaceStage(value: unknown): value is PlaceStage {
  return PLACE_STAGES.some((stage) => stage === value)
}

export interface SetupPlaceApi {
  placeHosts(): Promise<readonly string[]>
  placeServer(place: ServerPlace, from: PlaceStage): Promise<PlaceOutcome>
  cancelPlace(): Promise<void>
  onPlaceEvent(listener: (event: PlaceEvent) => void): () => void
}

export interface SetupApi extends SetupServerApi, SetupPlaceApi {
  snapshot(): Promise<SetupSnapshot>
  install(input: SetupInstallInput): Promise<SetupInstallResult>
  dismiss(): Promise<void>
  copy(text: string): Promise<void>
  getStarted?(): Promise<GetStartedPrefs>
  closeGetStarted?(outcome: GetStartedOutcome): Promise<GetStartedPrefs>
  reopenGetStarted?(): Promise<GetStartedPrefs>
}

export function toSetupToolRowView(row: SetupToolRow): SetupToolRowView {
  return {
    id: row.tool.id,
    label: row.tool.label,
    why: row.tool.why,
    level: row.tool.level,
    present: row.present,
    command: row.command,
    needsHomebrew: row.needsHomebrew,
  }
}

export type { SetupProbeResult }
