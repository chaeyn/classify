import { compareReleaseVersions, displayVersion } from '@chaeyn/classify-protocol'
import { t } from './i18n'

export const UPDATER_CHANNELS = {
  get: 'updater:get',
  settings: 'updater:settings',
  saveSettings: 'updater:save-settings',
  check: 'updater:check',
  restart: 'updater:restart',
  updateServer: 'updater:update-server',
  updateDevices: 'updater:update-devices',
  updateDevice: 'updater:update-device',
  changed: 'updater:changed',
} as const

export type UpdaterDisableReason = 'dev' | 'unsigned' | 'unsupported'

export type UpdateStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'disabled'; readonly reason: UpdaterDisableReason }
  | { readonly kind: 'checking' }
  | { readonly kind: 'available'; readonly version: string }
  | { readonly kind: 'not-available' }
  | { readonly kind: 'downloading'; readonly percent: number }
  | { readonly kind: 'ready'; readonly version: string }
  | { readonly kind: 'updating-server'; readonly version: string }
  | { readonly kind: 'error'; readonly message: string }

export type UpdateChannel = 'stable' | 'beta'

export type UpdaterSettings = {
  readonly autoCheck: boolean
  readonly channel: UpdateChannel
}

export const UPDATER_DEFAULTS: UpdaterSettings = {
  autoCheck: true,
  channel: 'stable',
}

const UPDATE_FEED_BASE = 'https://releases.classify.chaeyn.com/desktop'

const UPDATE_FEED_URLS: Record<UpdateChannel, string> = {
  stable: `${UPDATE_FEED_BASE}/0/latest`,
  beta: `${UPDATE_FEED_BASE}/0/beta`,
}

export const UPDATER_CHECK_INTERVAL_MS = 30 * 60 * 1000

export type UpdateGate =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'optional'; readonly latest: string; readonly text: string }
  | { readonly kind: 'forced'; readonly latest: string; readonly text: string }

export const UPDATE_GATE_HIDDEN: UpdateGate = { kind: 'hidden' }

type UpdateDeviceState = 'updating' | 'busy' | 'queued' | 'old' | 'failed'

export type UpdateDeviceResult = {
  readonly state: UpdateDeviceState
  readonly workers?: number
  readonly message?: string
}

export type UpdateDevice = {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly online: boolean
  readonly lastSeenAt: string | null
  readonly result?: UpdateDeviceResult
}

export type UpdaterSnapshot = {
  readonly status: UpdateStatus
  readonly settings: UpdaterSettings
  readonly currentVersion: string
  readonly releaseNotes: string
  readonly allowed: boolean
  readonly gate: UpdateGate
  readonly server: string | null
  readonly devices: readonly UpdateDevice[]
}

export type UpdateRestart = { readonly ok: true } | { readonly ok: false; readonly message: string }

export interface UpdaterApi {
  get(): Promise<UpdaterSnapshot>
  settings(): Promise<UpdaterSettings>
  saveSettings(settings: UpdaterSettings): Promise<UpdaterSettings>
  check(): Promise<UpdaterSnapshot>
  restartToUpdate(): Promise<UpdateRestart>
  updateServer(): Promise<UpdateRestart>
  updateDevices(): Promise<UpdateRestart>
  updateDevice(id: string): Promise<UpdateRestart>
  onChange(listener: (snapshot: UpdaterSnapshot) => void): () => void
}

type UpdatePlatform = 'darwin' | 'linux' | 'win32' | string

export type UpdateEligibility = {
  readonly isPackaged: boolean
  readonly platform: UpdatePlatform
  readonly isCodeSigned: boolean
}

export function updatesAllowed(env: UpdateEligibility): boolean {
  if (!env.isPackaged) return false
  if (env.platform === 'darwin') return env.isCodeSigned
  return false
}

export function disableReason(env: UpdateEligibility): UpdaterDisableReason | null {
  if (updatesAllowed(env)) return null
  if (!env.isPackaged) return 'dev'
  if (env.platform === 'darwin' && !env.isCodeSigned) return 'unsigned'
  return 'unsupported'
}

type ActiveWorkProbe = {
  readonly assistantRunsRunning: boolean
  readonly workspaceRunsRunning: boolean
}

export function hasActiveAgentWork(probe: ActiveWorkProbe): boolean {
  return probe.assistantRunsRunning || probe.workspaceRunsRunning
}

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return value === 'stable' || value === 'beta'
}

export function normalizeUpdateChannel(value: unknown): UpdateChannel | null {
  if (isUpdateChannel(value)) return value
  if (value === 'nightly' || value === 'dev' || value === 'development') return 'beta'
  return null
}

export function feedUrlForChannel(channel: UpdateChannel): string {
  return UPDATE_FEED_URLS[channel]
}

export function updaterFlagsForChannel(channel: UpdateChannel): {
  readonly allowPrerelease: boolean
  readonly allowDowngrade: boolean
} {
  return {
    allowPrerelease: channel === 'beta',
    allowDowngrade: false,
  }
}

export function isBetaBuild(version: string): boolean {
  return /-beta\.\d+/.test(version)
}

export function parseUpdaterSettings(raw: unknown): UpdaterSettings | string {
  if (typeof raw !== 'object' || raw === null) return 'Updater settings are missing.'
  const { autoCheck, channel } = raw as { autoCheck?: unknown; channel?: unknown }
  if (typeof autoCheck !== 'boolean') return 'Automatic update checks must be on or off.'
  if (channel === undefined) return { autoCheck, channel: 'stable' }
  const normalized = normalizeUpdateChannel(channel)
  if (!normalized) return 'Update channel must be Stable or Beta.'
  return { autoCheck, channel: normalized }
}

function describeDisabledReason(reason: UpdaterDisableReason): string {
  switch (reason) {
    case 'dev':
      return t('system.updates.disabled.dev')
    case 'unsigned':
      return t('system.updates.disabled.unsigned')
    case 'unsupported':
      return t('system.updates.disabled.unsupported')
  }
}

export function describeUpdateStatus(status: UpdateStatus): string {
  switch (status.kind) {
    case 'idle':
      return t('system.updates.status.idle')
    case 'disabled':
      return describeDisabledReason(status.reason)
    case 'checking':
      return t('system.updates.status.checking')
    case 'available':
      return t('system.updates.status.available', { version: displayVersion(status.version) })
    case 'not-available':
      return t('system.updates.status.upToDate')
    case 'downloading':
      return t('system.updates.status.downloading', { percent: Math.round(status.percent) })
    case 'ready':
      return t('system.updates.status.ready', { version: displayVersion(status.version) })
    case 'updating-server':
      return t('system.updates.status.updatingServer', { version: displayVersion(status.version) })
    case 'error':
      return status.message
  }
}

export function restartWithActiveWorkMessage(): string {
  return t('system.updates.restartActive')
}

type VersionMismatch = {
  readonly behind: 'server' | 'app'
  readonly app: string
  readonly server: string
}

export function versionMismatch(app: string, server: string | null): VersionMismatch | null {
  if (server === null) return null
  const order = compareReleaseVersions(app, server)
  if (order === null || order === 0) return null
  return { behind: order > 0 ? 'server' : 'app', app, server }
}
