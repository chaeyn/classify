import { compareReleaseVersions, displayVersion } from '@chaeyn/maru-protocol'
import { versionMismatch, type UpdateDevice, type UpdaterSnapshot } from '../../shared/updater'
import { formatDateTime, type T } from '../i18n'
import { isFake } from './demoMode'

const FAKE_SIDEBAR_UPDATE_VERSION = '0.2.0'
const FAKE_SIDEBAR_UPDATE_INSTALLED = '0.1.0'
const FAKE_SIDEBAR_UPDATE_SEEN = '2026-03-04T09:30:00.000Z'

export type SidebarUpdateState =
  'ready' | 'downloading' | 'updating' | 'offline' | 'queued' | 'busy' | 'old' | 'failed'

export type SidebarUpdateRow = {
  readonly key: string
  readonly device: 'app' | 'server' | 'joined'
  readonly name: string | null
  readonly installed: string
  readonly offered: string
  readonly state: SidebarUpdateState
  readonly percent?: number
  readonly reason?: string
  readonly offline?: boolean
  readonly lastSeenAt?: string | null
  readonly deviceId?: string
  readonly workers?: number
}

export type SidebarUpdate = readonly SidebarUpdateRow[]

type SidebarUpdateTarget = 'app' | 'server' | 'devices'

type UpdateView = Pick<UpdaterSnapshot, 'status' | 'gate' | 'currentVersion' | 'server' | 'devices'>

function versionText(version: string): string | null {
  const trimmed = version.trim()
  return trimmed.length > 0 ? trimmed : null
}

function newest(versions: readonly string[]): string {
  return versions.reduce((best, next) =>
    (compareReleaseVersions(best, next) ?? 0) < 0 ? next : best,
  )
}

function behind(installed: string, target: string): boolean {
  const order = compareReleaseVersions(installed, target)
  return order !== null && order < 0
}

function offeredApp(snapshot: UpdateView): string | null {
  const { status, gate } = snapshot
  if (status.kind === 'ready' || status.kind === 'available' || status.kind === 'updating-server') {
    return versionText(status.version)
  }
  return gate.kind === 'optional' ? versionText(gate.latest) : null
}

function joinedState(device: UpdateDevice): SidebarUpdateState {
  if (device.result) return device.result.state
  return device.online ? 'ready' : 'offline'
}

function joinedRow(device: UpdateDevice, offered: string): SidebarUpdateRow {
  const { result } = device
  return {
    key: `joined:${device.id}`,
    device: 'joined',
    name: device.name,
    installed: device.version,
    offered,
    state: joinedState(device),
    offline: !device.online,
    lastSeenAt: device.lastSeenAt,
    deviceId: device.id,
    ...(result?.workers === undefined ? {} : { workers: result.workers }),
    ...(result?.message === undefined || result.message === '' ? {} : { reason: result.message }),
  }
}

export function nextSidebarUpdate(
  previous: SidebarUpdate,
  snapshot: UpdateView | null | undefined,
): SidebarUpdate {
  if (!snapshot || snapshot.gate.kind === 'forced') return []
  const { status, currentVersion, server } = snapshot
  const mismatch = versionMismatch(currentVersion, server)
  const downloading = status.kind === 'downloading'
  const appOffered =
    offeredApp(snapshot) ??
    (mismatch?.behind === 'app' ? versionText(mismatch.server) : null) ??
    (downloading ? (previous.find((row) => row.device === 'app')?.offered ?? null) : null)
  const target = newest([
    currentVersion,
    ...(appOffered ? [appOffered] : []),
    ...(server ? [server] : []),
  ])
  const joint = status.kind === 'updating-server'
  const rows: SidebarUpdateRow[] = []
  if (appOffered) {
    rows.push({
      key: 'app',
      device: 'app',
      name: null,
      installed: currentVersion,
      offered: appOffered,
      state: downloading ? 'downloading' : joint ? 'updating' : 'ready',
      ...(downloading ? { percent: Math.floor(status.percent) } : {}),
    })
  }
  if (server !== null && behind(server, target)) {
    rows.push({
      key: 'server',
      device: 'server',
      name: null,
      installed: server,
      offered: target,
      state: joint ? 'updating' : 'ready',
    })
  }
  for (const device of snapshot.devices) {
    if (behind(device.version, target)) rows.push(joinedRow(device, target))
  }
  return rows
}

export function sidebarUpdate(snapshot: UpdateView | null | undefined): SidebarUpdate {
  return nextSidebarUpdate([], snapshot)
}

const STALE_DEVICE_MS = 7 * 24 * 60 * 60 * 1000

function isWaiting(row: SidebarUpdateRow): boolean {
  return row.device === 'joined' && (row.state === 'offline' || row.state === 'queued')
}

export function sidebarUpdateWaiting(update: SidebarUpdate): SidebarUpdateRow[] {
  return update.filter(isWaiting)
}

export function sidebarUpdateActionable(update: SidebarUpdate): boolean {
  return update.some((row) => !isWaiting(row))
}

export function waitingDeviceStale(row: SidebarUpdateRow, now: number): boolean {
  if (!row.lastSeenAt) return true
  const seen = new Date(row.lastSeenAt).getTime()
  return Number.isNaN(seen) || now - seen > STALE_DEVICE_MS
}

export function sidebarUpdateTarget(update: SidebarUpdate): SidebarUpdateTarget | null {
  if (update.some((row) => row.device === 'app')) return 'app'
  if (update.some((row) => row.device === 'server')) return 'server'
  return update.some((row) => row.device === 'joined' && !isWaiting(row)) ? 'devices' : null
}

export function sidebarUpdateProgress(
  update: SidebarUpdate,
  progress: { readonly busy: boolean; readonly failure: string | null },
): SidebarUpdate {
  const target = sidebarUpdateTarget(update)
  return update.map((row) => {
    if (row.device === 'joined') {
      return progress.busy && row.state === 'ready' ? { ...row, state: 'updating' } : row
    }
    if (progress.failure !== null && row.device === target) {
      return { ...row, state: 'failed', reason: progress.failure }
    }
    if (progress.busy && row.state === 'ready') return { ...row, state: 'updating' }
    return row
  })
}

export function rowName(row: SidebarUpdateRow, translate: T): string {
  if (row.device === 'app') return translate('sidebar.update.device.app')
  if (row.device === 'server') return translate('sidebar.update.device.server')
  return translate('sidebar.update.device.joined', { name: row.name ?? '' })
}

export function seenText(row: SidebarUpdateRow): string | null {
  if (!row.lastSeenAt) return null
  const at = new Date(row.lastSeenAt)
  if (Number.isNaN(at.getTime())) return null
  return formatDateTime(at, { dateStyle: 'medium', timeStyle: 'short' })
}

function rowState(row: SidebarUpdateRow, translate: T): string {
  switch (row.state) {
    case 'ready':
      return translate('sidebar.update.state.ready')
    case 'downloading':
      return translate('sidebar.update.state.downloading', { percent: row.percent ?? 0 })
    case 'updating':
      return translate('sidebar.update.state.updating')
    case 'failed':
      return translate('sidebar.update.state.failed', { reason: row.reason ?? '' })
    case 'offline': {
      const seen = seenText(row)
      return seen
        ? translate('sidebar.update.state.offlineSeen', { time: seen })
        : translate('sidebar.update.state.offline')
    }
    case 'queued':
      return translate('sidebar.update.state.queued')
    case 'busy':
      return translate(
        (row.workers ?? 0) === 1 ? 'sidebar.update.state.busyOne' : 'sidebar.update.state.busy',
        { workers: row.workers ?? 0 },
      )
    case 'old':
      return translate('sidebar.update.state.old', { name: row.name ?? '' })
  }
}

type SidebarUpdateLine = {
  readonly key: string
  readonly name: string
  readonly versions: string
  readonly state: string
  readonly retry: string | null
}

export function sidebarUpdateLines(update: SidebarUpdate, translate: T): SidebarUpdateLine[] {
  return update.map((row) => ({
    key: row.key,
    name: rowName(row, translate),
    versions: translate('sidebar.update.versions', {
      installed: displayVersion(row.installed),
      offered: displayVersion(row.offered),
    }),
    state: rowState(row, translate),
    retry:
      row.deviceId !== undefined && (row.state === 'failed' || row.state === 'busy')
        ? row.deviceId
        : null,
  }))
}

export function sidebarUpdateLabel(update: SidebarUpdate, translate: T): string {
  return sidebarUpdateLines(update, translate)
    .map((line) => `${line.name}, ${line.versions}, ${line.state}`)
    .join('. ')
}

type FakeSidebarUpdate = {
  readonly update: SidebarUpdate
  readonly percent: number | null
  readonly waiting?: SidebarUpdate
}

const fakeApp = (state: SidebarUpdateState, percent?: number): SidebarUpdateRow => ({
  key: 'app',
  device: 'app',
  name: null,
  installed: FAKE_SIDEBAR_UPDATE_INSTALLED,
  offered: FAKE_SIDEBAR_UPDATE_VERSION,
  state,
  ...(percent === undefined ? {} : { percent }),
})

const fakeServer: SidebarUpdateRow = {
  key: 'server',
  device: 'server',
  name: null,
  installed: '0.0.9',
  offered: FAKE_SIDEBAR_UPDATE_VERSION,
  state: 'ready',
}

const fakeMac = (offline: boolean): SidebarUpdateRow => ({
  key: 'joined:mac',
  device: 'joined',
  name: 'Test Mac',
  installed: '0.0.9',
  offered: FAKE_SIDEBAR_UPDATE_VERSION,
  state: offline ? 'offline' : 'ready',
  offline,
  lastSeenAt: FAKE_SIDEBAR_UPDATE_SEEN,
  deviceId: 'mac',
})

export function fakeSidebarUpdate(search: string): FakeSidebarUpdate | null {
  const params = new URLSearchParams(search)
  if (!isFake(params.get('fake'))) return null
  switch (params.get('fakeUpdate')) {
    case 'ready':
      return { update: [fakeApp('ready')], percent: null }
    case 'downloading':
      return { update: [fakeApp('downloading', 58)], percent: 58 }
    case 'server-behind':
      return { update: [fakeServer], percent: null }
    case 'several':
      return {
        update: [
          fakeApp('ready'),
          fakeServer,
          fakeMac(false),
          { ...fakeMac(true), key: 'joined:box', name: 'Test Box' },
        ],
        percent: null,
      }
    case 'devices':
      return {
        update: [
          fakeApp('ready'),
          fakeServer,
          fakeMac(false),
          {
            ...fakeMac(false),
            key: 'joined:busy',
            name: 'Test Studio',
            deviceId: 'studio',
            state: 'busy',
            workers: 2,
          },
          {
            ...fakeMac(false),
            key: 'joined:failed',
            name: 'Test Laptop',
            deviceId: 'laptop',
            state: 'failed',
            reason: 'no network',
          },
          {
            ...fakeMac(true),
            key: 'joined:queued',
            name: 'Test Box',
            deviceId: 'box',
            state: 'queued',
          },
          { ...fakeMac(false), key: 'joined:old', name: 'Test Pi', deviceId: 'pi', state: 'old' },
        ],
        percent: null,
      }
    case 'waiting':
      return {
        update: [fakeApp('ready')],
        percent: null,
        waiting: [
          fakeMac(true),
          {
            ...fakeMac(true),
            key: 'joined:box',
            name: 'Test Box',
            deviceId: 'box',
            lastSeenAt: null,
          },
        ],
      }
    default:
      return null
  }
}
