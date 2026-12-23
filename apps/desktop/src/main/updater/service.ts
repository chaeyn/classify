import { compareReleaseVersions } from '@chaeyn/classify-protocol'
import type {
  UpdateDevice,
  UpdateDeviceResult,
  UpdateChannel,
  UpdateEligibility,
  UpdateGate,
  UpdateStatus,
  UpdateRestart,
  UpdaterSettings,
  UpdaterSnapshot,
} from '../../shared/updater'
import {
  disableReason,
  feedUrlForChannel,
  UPDATE_GATE_HIDDEN,
  UPDATER_CHECK_INTERVAL_MS,
  UPDATER_DEFAULTS,
  updaterFlagsForChannel,
  updatesAllowed,
  versionMismatch,
} from '../../shared/updater'
import { decideFeed, notesForVersion, type SupportManifest } from './feed'
import {
  DEVICES_RETURN_MS,
  deviceResultOf,
  realClock,
  SERVER_POLL_MS,
  updateServerTo,
  type JointClock,
  type ServerPeer,
} from './joint'
import type { UpdaterSettingsStore } from './settings'

type UpdateInfoLike = { version?: string }
type ProgressLike = { percent?: number }
type UpdateCheckResultLike = {
  downloadPromise?: Promise<unknown> | null
  updateInfo?: UpdateInfoLike
} | null

export type AutoUpdaterLike = {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  allowDowngrade: boolean
  setFeedURL(options: string | { provider: 'generic'; url: string }): void
  checkForUpdates(): Promise<UpdateCheckResultLike>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: string, listener: (...args: unknown[]) => void): void
  removeAllListeners(event?: string): void
}

export type UpdaterService = {
  snapshot(): UpdaterSnapshot
  settings(): Promise<UpdaterSettings>
  saveSettings(settings: UpdaterSettings): Promise<UpdaterSettings>
  check(): Promise<UpdaterSnapshot>
  restartToUpdate(): Promise<UpdateRestart>
  updateServer(): Promise<UpdateRestart>
  updateDevices(): Promise<UpdateRestart>
  updateDevice(id: string): Promise<UpdateRestart>
  refreshServer(): Promise<void>
  start(): () => void
  onChange(listener: (snapshot: UpdaterSnapshot) => void): () => void
}

type OwnServer = {
  owns(): boolean
  daemon(): Promise<string | null>
  update(): Promise<UpdateRestart>
}

type UpdaterServiceDeps = {
  eligibility: UpdateEligibility | Promise<UpdateEligibility>
  currentVersion: string
  settings: UpdaterSettingsStore
  createAutoUpdater: () => AutoUpdaterLike
  readManifest?: (feedUrl: string) => Promise<SupportManifest | null>
  peer?: ServerPeer
  ownServer?: OwnServer
  clock?: JointClock
  onResume?: (listener: () => void) => () => void
  onDeviceChange?: (listener: () => void) => () => void
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
  log?: (message: string, error?: unknown) => void
  beforeRestart?: () => Promise<void>
}

export function createUpdaterService(deps: UpdaterServiceDeps): UpdaterService {
  const setIntervalFn = deps.setIntervalFn ?? setInterval
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval
  const log = deps.log ?? (() => {})

  let settingsCache: UpdaterSettings = { ...UPDATER_DEFAULTS }
  let status: UpdateStatus = { kind: 'idle' }
  let gate: UpdateGate = UPDATE_GATE_HIDDEN
  let releaseNotes = ''
  let server: string | null = null
  let devices: readonly UpdateDevice[] = []
  const marks = new Map<string, { readonly from: string; readonly result: UpdateDeviceResult }>()
  const listeners = new Set<(snapshot: UpdaterSnapshot) => void>()
  let updater: AutoUpdaterLike | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let checking = false

  let allowed = false
  const eligible = (resolved: UpdateEligibility): void => {
    allowed = updatesAllowed(resolved)
    status = initialStatus(resolved)
  }
  const eligibilityReady: Promise<void> =
    deps.eligibility instanceof Promise
      ? deps.eligibility.then(eligible, (error: unknown) => {
          log('could not read update eligibility', error)
        })
      : (eligible(deps.eligibility), Promise.resolve())

  function snapshot(): UpdaterSnapshot {
    return {
      status,
      settings: settingsCache,
      currentVersion: deps.currentVersion,
      releaseNotes,
      allowed,
      gate,
      server,
      devices: devices.map((device) => {
        const mark = marks.get(device.id)
        return mark ? { ...device, result: mark.result } : device
      }),
    }
  }

  function notify(): void {
    const view = snapshot()
    for (const listener of listeners) listener(view)
  }

  function publish(next: UpdateStatus): void {
    status = next
    const view = snapshot()
    for (const listener of listeners) listener(view)
  }

  function applyChannel(instance: AutoUpdaterLike, channel: UpdateChannel): void {
    const flags = updaterFlagsForChannel(channel)
    instance.setFeedURL({ provider: 'generic', url: feedUrlForChannel(channel) })
    instance.allowPrerelease = flags.allowPrerelease
    instance.allowDowngrade = flags.allowDowngrade
  }

  function attachUpdater(): AutoUpdaterLike | null {
    if (!allowed) return null
    if (updater) {
      applyChannel(updater, settingsCache.channel)
      return updater
    }
    try {
      updater = deps.createAutoUpdater()
      updater.autoDownload = true
      updater.autoInstallOnAppQuit = false
      applyChannel(updater, settingsCache.channel)
      updater.on('checking-for-update', () => {
        checking = true
        if (status.kind !== 'ready') publish({ kind: 'checking' })
      })
      updater.on('update-available', (info) => {
        const version = versionOf(info)
        if (!replacesReady(version)) return
        publish({ kind: 'available', version })
      })
      updater.on('update-not-available', () => {
        checking = false
        if (status.kind !== 'ready') publish({ kind: 'not-available' })
      })
      updater.on('download-progress', (progress) => {
        if (status.kind === 'ready') return
        publish({ kind: 'downloading', percent: percentOf(progress) })
      })
      updater.on('update-downloaded', (info) => {
        checking = false
        const version = versionOf(info)
        if (replacesReady(version)) publish({ kind: 'ready', version })
      })
      updater.on('error', (error) => {
        checking = false
        const message = error instanceof Error ? error.message : String(error)
        log('updater error', error)
        if (status.kind !== 'ready') publish({ kind: 'error', message: friendlyError(message) })
      })
      return updater
    } catch (error) {
      log('could not create autoUpdater', error)
      publish({
        kind: 'error',
        message: 'Could not start the update service.',
      })
      return null
    }
  }

  function replacesReady(version: string): boolean {
    return status.kind !== 'ready' || isBehind(status.version, version)
  }

  async function refreshSettings(): Promise<UpdaterSettings> {
    settingsCache = await deps.settings.load()
    return settingsCache
  }

  async function refreshGate(): Promise<void> {
    if (!deps.readManifest) return
    let next: UpdateGate = UPDATE_GATE_HIDDEN
    let nextNotes = ''
    try {
      const manifest = await deps.readManifest(feedUrlForChannel(settingsCache.channel))
      next = decideFeed(deps.currentVersion, manifest)
      nextNotes = notesForVersion(deps.currentVersion, manifest)
    } catch (error) {
      log('update manifest failed', error)
    }
    if (JSON.stringify(gate) === JSON.stringify(next) && releaseNotes === nextNotes) return
    gate = next
    releaseNotes = nextNotes
    const view = snapshot()
    for (const listener of listeners) listener(view)
  }

  async function readServer(): Promise<boolean> {
    if (!deps.peer) return false
    const next = await deps.peer.version().catch(() => null)
    const listed = next === null ? [] : await deps.peer.devices().catch(() => devices)
    const own = await deps.ownServer?.daemon().catch(() => null)
    const nextDevices = listed.filter((device) => device.id !== own)
    let marksChanged = false
    for (const [id, mark] of marks) {
      if (nextDevices.find((device) => device.id === id)?.version === mark.from) continue
      marks.delete(id)
      marksChanged = true
    }
    const devicesChanged = JSON.stringify(nextDevices) !== JSON.stringify(devices)
    const serverChanged = next !== server
    if (!serverChanged && !devicesChanged && !marksChanged) return false
    server = next
    devices = nextDevices
    notify()
    return serverChanged
  }

  async function refreshServer(): Promise<void> {
    const changed = await readServer()
    if (!changed || !allowed || !settingsCache.autoCheck || checking) return
    if (versionMismatch(deps.currentVersion, server)?.behind === 'app') void check()
  }

  async function check(): Promise<UpdaterSnapshot> {
    if (deps.peer) await readServer()
    if (!allowed) return snapshot()
    await refreshSettings()
    await refreshGate()
    if (status.kind === 'updating-server') return snapshot()
    const instance = attachUpdater()
    if (!instance) return snapshot()
    if (checking) return snapshot()
    try {
      checking = true
      if (status.kind === 'ready') {
        await checkNewer(instance, 'could not check for a newer update')
      } else {
        publish({ kind: 'checking' })
        await instance.checkForUpdates()
      }
    } catch (error) {
      checking = false
      const message = error instanceof Error ? error.message : String(error)
      log('checkForUpdates failed', error)
      if (status.kind !== 'ready') publish({ kind: 'error', message: friendlyError(message) })
    }
    return snapshot()
  }

  async function checkNewer(instance: AutoUpdaterLike, logMessage: string): Promise<void> {
    const readyVersion = status.kind === 'ready' ? status.version : null
    if (readyVersion === null) return
    try {
      const autoDownload = instance.autoDownload
      instance.autoDownload = false
      let result: UpdateCheckResultLike
      try {
        result = await instance.checkForUpdates()
      } finally {
        instance.autoDownload = autoDownload
      }
      const offered = result?.updateInfo?.version
      if (typeof offered === 'string' && offered.length > 0 && isBehind(readyVersion, offered)) {
        await instance.downloadUpdate()
      }
    } catch (error) {
      log(logMessage, error)
    } finally {
      checking = false
    }
  }

  async function newestDownload(
    instance: AutoUpdaterLike,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    await checkNewer(instance, 'could not check for a newer update before restarting')
    if (status.kind === 'ready') return { ok: true, version: status.version }
    const reason =
      status.kind === 'error' ? status.message : 'The newest update did not finish downloading.'
    return { ok: false, message: reason }
  }

  function jointTarget(): string {
    const versions = [deps.currentVersion, ...(server ? [server] : [])]
    return versions.reduce((best, next) =>
      (compareReleaseVersions(best, next) ?? 0) < 0 ? next : best,
    )
  }

  function isBehind(installed: string, target: string): boolean {
    const order = compareReleaseVersions(installed, target)
    return order !== null && order < 0
  }

  async function watchStarted(ids: readonly string[], target: string): Promise<void> {
    const clock = deps.clock ?? realClock
    const deadline = clock.now() + DEVICES_RETURN_MS
    const waiting = () => ids.filter((id) => marks.get(id)?.result.state === 'updating')
    while (clock.now() < deadline && waiting().length > 0) {
      await clock.sleep(SERVER_POLL_MS)
      await readServer()
    }
    for (const id of waiting()) {
      const mark = marks.get(id)
      if (mark) {
        marks.set(id, {
          from: mark.from,
          result: { state: 'failed', message: `It did not come back on ${target}.` },
        })
      }
    }
    notify()
  }

  async function updateJoined(target: string, only?: string): Promise<UpdateRestart> {
    const peer = deps.peer
    if (!peer) return { ok: false, message: 'No Classify Server is paired.' }
    const asking = devices.filter((device) =>
      only === undefined ? isBehind(device.version, target) : device.id === only,
    )
    for (const device of asking) {
      marks.set(device.id, { from: device.version, result: { state: 'updating' } })
    }
    notify()
    try {
      const outcomes = await peer.updateDevices(target, only)
      for (const device of asking) marks.delete(device.id)
      const started: string[] = []
      for (const outcome of outcomes) {
        const device = devices.find((item) => item.id === outcome.device)
        const result = deviceResultOf(outcome)
        if (!device || !result) continue
        marks.set(device.id, { from: device.version, result })
        if (result.state === 'updating') started.push(device.id)
      }
      notify()
      if (started.length > 0) void watchStarted(started, target)
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log('devices.update failed', error)
      for (const device of asking) {
        marks.set(device.id, { from: device.version, result: { state: 'failed', message } })
      }
      notify()
      return { ok: false, message }
    }
  }

  async function updateDevices(): Promise<UpdateRestart> {
    return updateJoined(jointTarget())
  }

  async function updateDevice(id: string): Promise<UpdateRestart> {
    return updateJoined(jointTarget(), id)
  }

  async function restartToUpdate(): Promise<UpdateRestart> {
    if (status.kind === 'updating-server') {
      return { ok: false, message: 'Classify Server is already updating.' }
    }
    if (status.kind !== 'ready') {
      throw new Error('No update is ready to install.')
    }
    const instance = attachUpdater()
    if (!instance) throw new Error('Updates are not available in this build.')
    let newest = await newestDownload(instance)
    if (!newest.ok) return { ok: false, message: `${newest.message} The app was not restarted.` }
    const peer = deps.peer
    if (peer) {
      const updateTo = async (version: string): Promise<UpdateRestart> => {
        publish({ kind: 'updating-server', version })
        await updateJoined(version)
        const outcome = deps.ownServer?.owns()
          ? ({ ok: true } as const)
          : await updateServerTo(peer, version, deps.clock ?? realClock)
        await readServer()
        publish({ kind: 'ready', version })
        return outcome
      }
      const tried = newest.version
      let outcome = await updateTo(tried)
      if (!outcome.ok) {
        newest = await newestDownload(instance)
        if (newest.ok && newest.version !== tried) outcome = await updateTo(newest.version)
      }
      if (!outcome.ok)
        return { ok: false, message: `${outcome.message} The app was not restarted.` }
    }
    await deps.beforeRestart?.().catch((error: unknown) => {
      log('Could not save window state before restarting', error)
    })
    instance.quitAndInstall(false, true)
    return { ok: true }
  }

  async function updateServer(): Promise<UpdateRestart> {
    if (!deps.peer) return { ok: false, message: 'No Classify Server is paired.' }
    const outcome = deps.ownServer?.owns()
      ? await deps.ownServer.update()
      : await updateServerTo(deps.peer, deps.currentVersion, deps.clock ?? realClock)
    await readServer()
    return outcome
  }

  function start(): () => void {
    let cancelled = false
    const stopResume = deps.onResume?.(() => {
      if (allowed && settingsCache.autoCheck) void check()
      else void refreshServer()
    })
    const stopDeviceChange = deps.onDeviceChange?.(() => void refreshServer())
    void Promise.all([deps.settings.load(), eligibilityReady]).then(([loaded]) => {
      if (cancelled) return
      settingsCache = loaded
      for (const listener of listeners) listener(snapshot())
      if (!allowed || !loaded.autoCheck) return
      void check()
      timer = setIntervalFn(() => {
        if (settingsCache.autoCheck) void check()
      }, UPDATER_CHECK_INTERVAL_MS)
    })
    return () => {
      cancelled = true
      stopResume?.()
      stopDeviceChange?.()
      if (timer) {
        clearIntervalFn(timer)
        timer = null
      }
      updater?.removeAllListeners()
      updater = null
    }
  }

  return {
    snapshot,
    async settings() {
      settingsCache = await deps.settings.load()
      return settingsCache
    },
    async saveSettings(next) {
      const previousChannel = settingsCache.channel
      settingsCache = await deps.settings.save(next)
      if (updater) applyChannel(updater, settingsCache.channel)
      for (const listener of listeners) listener(snapshot())
      const channelChanged = previousChannel !== settingsCache.channel
      if (allowed && (channelChanged || (settingsCache.autoCheck && status.kind === 'idle'))) {
        if (channelChanged && status.kind !== 'disabled' && status.kind !== 'ready') {
          checking = false
          status = { kind: 'idle' }
        }
        if (settingsCache.autoCheck || channelChanged) void check()
      }
      return settingsCache
    },
    check,
    restartToUpdate,
    updateServer,
    updateDevices,
    updateDevice,
    refreshServer,
    start,
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function initialStatus(eligibility: UpdateEligibility): UpdateStatus {
  const reason = disableReason(eligibility)
  if (reason) return { kind: 'disabled', reason }
  return { kind: 'idle' }
}

function versionOf(info: unknown): string {
  if (typeof info === 'object' && info !== null && 'version' in info) {
    const version = (info as UpdateInfoLike).version
    if (typeof version === 'string' && version.length > 0) return version
  }
  return 'unknown'
}

function percentOf(progress: unknown): number {
  if (typeof progress === 'object' && progress !== null && 'percent' in progress) {
    const percent = (progress as ProgressLike).percent
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      return Math.max(0, Math.min(100, percent))
    }
  }
  return 0
}

function friendlyError(message: string): string {
  const lower = message.toLowerCase()
  if (lower.includes('404') || lower.includes('not found')) {
    return 'No update feed found on releases.classify.chaeyn.com yet.'
  }
  if (lower.includes('enotfound') || lower.includes('network') || lower.includes('econnrefused')) {
    return 'Could not reach the public release host to check for updates.'
  }
  return message
}

export function loadElectronAutoUpdater(): AutoUpdaterLike {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('electron-updater') as { autoUpdater: AutoUpdaterLike }
  return mod.autoUpdater
}

export function createDisabledUpdaterService(currentVersion: string): UpdaterService {
  const snapshot: UpdaterSnapshot = {
    status: { kind: 'disabled', reason: 'unsupported' },
    settings: UPDATER_DEFAULTS,
    currentVersion,
    releaseNotes: '',
    allowed: false,
    gate: UPDATE_GATE_HIDDEN,
    server: null,
    devices: [],
  }
  const refused: UpdateRestart = { ok: false, message: 'Updates are off in bench mode.' }
  return {
    snapshot: () => snapshot,
    settings: async () => UPDATER_DEFAULTS,
    saveSettings: async (settings) => settings,
    check: async () => snapshot,
    restartToUpdate: async () => refused,
    updateServer: async () => refused,
    updateDevices: async () => refused,
    updateDevice: async () => refused,
    refreshServer: async () => undefined,
    start: () => () => undefined,
    onChange: () => () => undefined,
  }
}
