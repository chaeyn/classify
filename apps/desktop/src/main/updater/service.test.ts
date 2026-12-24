import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UPDATER_CHECK_INTERVAL_MS,
  UPDATER_DEFAULTS,
  type UpdateDevice,
  type UpdateEligibility,
} from '../../shared/updater'
import type { DeviceOutcome, JointClock, ServerPeer } from './joint'
import { createUpdaterService, type AutoUpdaterLike } from './service'
import type { UpdaterSettingsStore } from './settings'

function memorySettings(
  initial = UPDATER_DEFAULTS,
): UpdaterSettingsStore & { value: typeof UPDATER_DEFAULTS } {
  const store = {
    value: { ...initial },
    async load() {
      return store.value
    },
    async save(settings: typeof UPDATER_DEFAULTS) {
      store.value = settings
      return settings
    },
  }
  return store
}

function fakeUpdater(): AutoUpdaterLike & {
  feedUrl: string | null
  emit(event: string, ...args: unknown[]): void
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const auto: AutoUpdaterLike & {
    feedUrl: string | null
    emit(event: string, ...args: unknown[]): void
  } = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: false,
    feedUrl: null,
    setFeedURL(options) {
      auto.feedUrl =
        typeof options === 'string'
          ? options
          : typeof options === 'object' && options && 'url' in options
            ? String(options.url)
            : null
    },
    async checkForUpdates() {
      return null
    },
    async downloadUpdate() {
      return []
    },
    quitAndInstall: vi.fn(),
    on(event, listener) {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
    },
    removeAllListeners(event) {
      if (event) listeners.delete(event)
      else listeners.clear()
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
  }
  return auto
}

const signedMac: UpdateEligibility = {
  isPackaged: true,
  platform: 'darwin',
  isCodeSigned: true,
}

describe('createUpdaterService', () => {
  it('stays disabled for unsigned builds and never creates autoUpdater', async () => {
    const createAutoUpdater = vi.fn()
    const service = createUpdaterService({
      eligibility: { ...signedMac, isCodeSigned: false },
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater,
    })
    expect(service.snapshot().status).toEqual({ kind: 'disabled', reason: 'unsigned' })
    expect(service.snapshot().allowed).toBe(false)
    await service.check()
    expect(createAutoUpdater).not.toHaveBeenCalled()
  })

  it('does not check for updates until a pending eligibility resolves', async () => {
    let resolve: (value: UpdateEligibility) => void = () => {}
    const pending = new Promise<UpdateEligibility>((done) => (resolve = done))
    const auto = fakeUpdater()
    const checkForUpdates = vi.fn(async () => null)
    auto.checkForUpdates = checkForUpdates
    const service = createUpdaterService({
      eligibility: pending,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      setIntervalFn: vi.fn() as unknown as typeof setInterval,
    })
    service.start()
    await Promise.resolve()
    expect(service.snapshot().allowed).toBe(false)
    expect(checkForUpdates).not.toHaveBeenCalled()
    resolve(signedMac)
    await vi.waitFor(() => expect(checkForUpdates).toHaveBeenCalledOnce())
    expect(service.snapshot().allowed).toBe(true)
  })

  it('checks, downloads, and marks ready', async () => {
    const auto = fakeUpdater()
    auto.checkForUpdates = async () => {
      auto.emit('update-available', { version: '0.4.0' })
      auto.emit('download-progress', { percent: 40 })
      auto.emit('update-downloaded', { version: '0.4.0' })
      return null
    }
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
    })
    const seen: string[] = []
    service.onChange((snap) => seen.push(snap.status.kind))

    await service.check()

    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })
    expect(seen).toContain('checking')
    expect(seen).toContain('available')
    expect(seen).toContain('downloading')
    expect(seen).toContain('ready')

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    expect(auto.quitAndInstall).toHaveBeenCalled()
  })

  it('saves window state before it quits to install, even when saving fails', async () => {
    const auto = fakeUpdater()
    auto.checkForUpdates = async () => {
      auto.emit('update-downloaded', { version: '0.4.0' })
      return null
    }
    const order: string[] = []
    auto.quitAndInstall = vi.fn(() => {
      order.push('quit')
    })
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      beforeRestart: async () => {
        order.push('save')
        throw new Error('disk full')
      },
    })
    await service.check()

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    expect(order).toEqual(['save', 'quit'])
  })

  it('maps a missing feed to an actionable message', async () => {
    const auto = fakeUpdater()
    auto.checkForUpdates = async () => {
      throw new Error('HttpError: 404 Not Found')
    }
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
    })
    await service.check()
    expect(service.snapshot().status).toMatchObject({
      kind: 'error',
      message: expect.stringMatching(/releases\.classify\.chaeyn\.com/),
    })
  })

  it('skips automatic checks when the setting is off', async () => {
    const auto = fakeUpdater()
    const checkForUpdates = vi.spyOn(auto, 'checkForUpdates')
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings({ autoCheck: false, channel: 'stable' }),
      createAutoUpdater: () => auto,
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
    })
    const stop = service.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(checkForUpdates).not.toHaveBeenCalled()
    stop()
  })

  it('points the Stable channel at desktop/0/latest without downgrade', async () => {
    const auto = fakeUpdater()
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.7.0-beta.12',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
    })
    await service.check()
    expect(auto.feedUrl).toBe('https://releases.classify.chaeyn.com/desktop/0/latest')
    expect(auto.allowPrerelease).toBe(false)
    expect(auto.allowDowngrade).toBe(false)
  })

  it('points Beta at desktop/0/beta without enabling downgrade', async () => {
    const auto = fakeUpdater()
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.7.0-beta.2',
      settings: memorySettings({ autoCheck: true, channel: 'beta' }),
      createAutoUpdater: () => auto,
    })
    await service.check()
    expect(auto.feedUrl).toBe('https://releases.classify.chaeyn.com/desktop/0/beta')
    expect(auto.allowPrerelease).toBe(true)
    expect(auto.allowDowngrade).toBe(false)
  })

  it('re-checks when the channel changes without enabling downgrade', async () => {
    const auto = fakeUpdater()
    auto.checkForUpdates = async () => {
      auto.emit('update-not-available')
      return null
    }
    const checkForUpdates = vi.spyOn(auto, 'checkForUpdates')
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.7.0-beta.2',
      settings: memorySettings({ autoCheck: false, channel: 'beta' }),
      createAutoUpdater: () => auto,
    })
    await service.check()
    checkForUpdates.mockClear()
    await service.saveSettings({ autoCheck: false, channel: 'stable' })
    await Promise.resolve()
    await Promise.resolve()
    expect(auto.feedUrl).toBe('https://releases.classify.chaeyn.com/desktop/0/latest')
    expect(auto.allowDowngrade).toBe(false)
    expect(checkForUpdates).toHaveBeenCalled()
  })
})

afterEach(() => {
  vi.useRealTimers()
})

const joinedMac = (version: string): UpdateDevice => ({
  id: 'd1',
  name: 'Test Mac',
  version,
  online: true,
  lastSeenAt: '2026-01-01T10:00:00.000Z',
})

function fakePeer(
  version: string | null,
  fail?: string,
  devices: readonly UpdateDevice[] = [],
  answerDevices: (
    version: string,
    device?: string,
  ) => Promise<readonly DeviceOutcome[]> = async () => [],
): ServerPeer & { calls: string[]; deviceCalls: string[]; order: string[] } {
  let current = version
  const calls: string[] = []
  const deviceCalls: string[] = []
  const order: string[] = []
  return {
    calls,
    deviceCalls,
    order,
    version: async () => current,
    devices: async () => devices,
    updateDevices: async (target, device) => {
      deviceCalls.push(device === undefined ? target : `${target}:${device}`)
      order.push('devices')
      return answerDevices(target, device)
    },
    update: async (target) => {
      calls.push(target)
      order.push('server')
      if (fail) throw new Error(fail)
      current = target
    },
  }
}

const instantClock: JointClock = {
  now: (() => {
    let at = 0
    return () => (at += 1000)
  })(),
  sleep: async () => undefined,
}

function readyService(peer: ServerPeer) {
  const auto = fakeUpdater()
  auto.checkForUpdates = async () => {
    auto.emit('update-downloaded', { version: '0.4.0' })
    return null
  }
  const service = createUpdaterService({
    eligibility: signedMac,
    currentVersion: '0.3.0',
    settings: memorySettings(),
    createAutoUpdater: () => auto,
    peer,
    clock: instantClock,
  })
  return { auto, service }
}

describe('update timing', () => {
  it('checks on start, every 30 minutes, and on wake from sleep', async () => {
    vi.useFakeTimers()
    expect(UPDATER_CHECK_INTERVAL_MS).toBe(30 * 60 * 1000)
    const auto = fakeUpdater()
    const checkForUpdates = vi.fn(async () => {
      auto.emit('update-not-available')
      return null
    })
    auto.checkForUpdates = checkForUpdates
    let wake: () => void = () => undefined
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      onResume: (listener) => {
        wake = listener
        return () => {
          wake = () => undefined
        }
      },
    })
    const stop = service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(UPDATER_CHECK_INTERVAL_MS - 1)
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(checkForUpdates).toHaveBeenCalledTimes(2)
    wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(checkForUpdates).toHaveBeenCalledTimes(3)
    stop()
    await vi.advanceTimersByTimeAsync(UPDATER_CHECK_INTERVAL_MS * 2)
    expect(checkForUpdates).toHaveBeenCalledTimes(3)
  })
})

function movingFeed(versions: { feed: string }) {
  const auto = fakeUpdater()
  const download = async () => {
    auto.emit('download-progress', { percent: 50 })
    auto.emit('update-downloaded', { version: versions.feed })
    return []
  }
  auto.downloadUpdate = download
  auto.checkForUpdates = async () => {
    auto.emit('checking-for-update')
    const version = versions.feed
    auto.emit('update-available', { version })
    if (!auto.autoDownload) return { updateInfo: { version }, downloadPromise: null }
    return { updateInfo: { version }, downloadPromise: download() }
  }
  return auto
}

function macUpdater(feed: { version: string }) {
  const auto = fakeUpdater()
  const downloads: string[] = []
  const failures: string[] = []
  let installed: string | null = null
  let downloadedVersion: string | null = null
  let offeredVersion: string | null = null
  let staged: { version: string; complete: boolean } | null = null
  let squirrelDownloadedUpdate = false

  const stage = (version: string): { version: string; complete: boolean } => {
    const next = { version, complete: false }
    staged = next
    setTimeout(() => {
      next.complete = true
      squirrelDownloadedUpdate = true
    }, 0)
    return next
  }

  const installStaged = () => {
    if (staged === null || !staged.complete) {
      failures.push('ShipIt: Update bundle no longer exists, aborting update')
      return
    }
    installed = staged.version
  }

  const waitForStage = (target: { version: string; complete: boolean }) => {
    const check = () => {
      if (target.complete) installStaged()
      else setTimeout(check, 0)
    }
    check()
  }

  const startDownload = (version: string): Promise<unknown> => {
    downloads.push(version)
    downloadedVersion = version
    auto.emit('download-progress', { percent: 50 })
    auto.emit('update-downloaded', { version })
    if (auto.autoInstallOnAppQuit) stage(version)
    return Promise.resolve()
  }

  auto.checkForUpdates = async () => {
    auto.emit('checking-for-update')
    const version = feed.version
    offeredVersion = version
    auto.emit('update-available', { version })
    if (!auto.autoDownload) return { updateInfo: { version }, downloadPromise: null }
    return { updateInfo: { version }, downloadPromise: startDownload(version) }
  }

  auto.downloadUpdate = async () => {
    if (offeredVersion === null) throw new Error('No update was offered')
    await startDownload(offeredVersion)
    return []
  }

  auto.quitAndInstall = vi.fn(() => {
    if (squirrelDownloadedUpdate) {
      installStaged()
      return
    }
    if (!auto.autoInstallOnAppQuit) {
      const target = stage(downloadedVersion ?? offeredVersion ?? feed.version)
      waitForStage(target)
      return
    }
    if (staged) waitForStage(staged)
    else installStaged()
  })

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10))

  return {
    auto,
    downloads,
    failures,
    settle,
    get installed() {
      return installed
    },
  }
}

describe('macOS Squirrel restart', () => {
  it('installs a ready update without downloading it again', async () => {
    const feed = { version: '0.4.0' }
    const mac = macUpdater(feed)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => mac.auto,
    })
    await service.check()
    await mac.settle()
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(mac.installed).toBe('0.4.0'))

    expect(mac.downloads).toEqual(['0.4.0'])
    expect(mac.failures).toEqual([])
    expect(mac.auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('keeps the staged bundle intact across a periodic check with the same version', async () => {
    const feed = { version: '0.4.0' }
    const mac = macUpdater(feed)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => mac.auto,
    })
    await service.check()
    await mac.settle()

    await service.check()
    await mac.settle()
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })
    expect(mac.downloads).toEqual(['0.4.0'])

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(mac.installed).toBe('0.4.0'))
    expect(mac.failures).toEqual([])
  })

  it('updates the server first and installs a newer release found on restart', async () => {
    const feed = { version: '0.4.0' }
    const mac = macUpdater(feed)
    const peer = fakePeer('0.3.0')
    const timeline: string[] = []
    const update = peer.update
    peer.update = async (target) => {
      timeline.push(`server:${target}`)
      await update(target)
    }
    const quit = mac.auto.quitAndInstall
    mac.auto.quitAndInstall = vi.fn((...args: unknown[]) => {
      timeline.push('quit')
      quit(...(args as [boolean?, boolean?]))
    })
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => mac.auto,
      peer,
      clock: instantClock,
    })
    await service.check()
    await mac.settle()
    feed.version = '0.5.0'

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(mac.installed).toBe('0.5.0'))

    expect(timeline).toEqual(['server:0.5.0', 'quit'])
    expect(mac.downloads).toEqual(['0.4.0', '0.5.0'])
    expect(mac.failures).toEqual([])
  })

  it('installs the ready update when the final feed check fails', async () => {
    const feed = { version: '0.4.0' }
    const mac = macUpdater(feed)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => mac.auto,
    })
    await service.check()
    await mac.settle()
    mac.auto.checkForUpdates = async () => {
      mac.auto.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED network'))
      throw new Error('net::ERR_INTERNET_DISCONNECTED network')
    }

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    await vi.waitFor(() => expect(mac.installed).toBe('0.4.0'))

    expect(mac.downloads).toEqual(['0.4.0'])
    expect(mac.failures).toEqual([])
  })
})

describe('stale ready update', () => {
  it('updates the server and the app to the newest release when a newer one came out after the download', async () => {
    const feed = { feed: '0.4.0' }
    const auto = movingFeed(feed)
    const peer = fakePeer('0.3.0')
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      peer,
      clock: instantClock,
    })
    await service.check()
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })
    feed.feed = '0.5.0'
    const kinds: string[] = []
    service.onChange((snap) => kinds.push(snap.status.kind))

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })

    expect(peer.calls).toEqual(['0.5.0'])
    expect(kinds).toContain('downloading')
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.5.0' })
    expect(auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('replaces a stale ready update on the next check and keeps it while the feed is unchanged', async () => {
    const feed = { feed: '0.4.0' }
    const auto = movingFeed(feed)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
    })
    await service.check()
    const kinds: string[] = []
    service.onChange((snap) => kinds.push(snap.status.kind))

    await service.check()
    expect(kinds.filter((kind) => kind !== 'ready')).toEqual([])
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })

    feed.feed = '0.5.0'
    await service.check()
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.5.0' })
  })

  it('keeps the ready update when a check fails', async () => {
    const feed = { feed: '0.4.0' }
    const auto = movingFeed(feed)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
    })
    await service.check()
    auto.checkForUpdates = async () => {
      auto.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED network'))
      throw new Error('net::ERR_INTERNET_DISCONNECTED network')
    }

    await service.check()
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })
    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    expect(auto.quitAndInstall).toHaveBeenCalled()
  })

  it('checks again and retries once when the server refuses a release that is no longer the newest', async () => {
    const feed = { feed: '0.4.0' }
    const auto = movingFeed(feed)
    const peer = fakePeer('0.3.0')
    const update = peer.update
    peer.update = async (target) => {
      if (target === '0.4.0') {
        peer.calls.push(target)
        feed.feed = '0.5.0'
        throw new Error('classify install: MARU_VERSION=v0.4.0 is not the newest release (0.5.0)')
      }
      await update(target)
    }
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      peer,
      clock: instantClock,
    })
    await service.check()

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })

    expect(peer.calls).toEqual(['0.4.0', '0.5.0'])
    expect(auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })
})

describe('joint update', () => {
  it('updates the paired server first, then restarts the app', async () => {
    const peer = fakePeer('0.3.0')
    const { auto, service } = readyService(peer)
    await service.check()
    expect(service.snapshot().server).toBe('0.3.0')
    const kinds: string[] = []
    service.onChange((snap) => kinds.push(snap.status.kind))

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })

    expect(peer.calls).toEqual(['0.4.0'])
    expect(kinds).toContain('updating-server')
    expect(service.snapshot().server).toBe('0.4.0')
    expect(auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('stops before the app restarts when the server update fails', async () => {
    const peer = fakePeer(
      '0.3.0',
      'The server update failed: no network. Classify Server keeps running 0.3.0.',
    )
    const { auto, service } = readyService(peer)
    await service.check()

    const outcome = await service.restartToUpdate()

    expect(outcome).toEqual({
      ok: false,
      message:
        'Classify Server did not update. The server update failed: no network. Classify Server keeps running 0.3.0. The app was not restarted.',
    })
    expect(auto.quitAndInstall).not.toHaveBeenCalled()
    expect(service.snapshot().server).toBe('0.3.0')
    expect(service.snapshot().status).toEqual({ kind: 'ready', version: '0.4.0' })
  })

  it('stops when the server does not come back on the new version', async () => {
    const peer: ServerPeer = {
      version: async () => '0.3.0',
      devices: async () => [],
      update: async () => undefined,
      updateDevices: async () => [],
    }
    const { auto, service } = readyService(peer)
    await service.check()

    const outcome = await service.restartToUpdate()

    expect(outcome.ok).toBe(false)
    expect(outcome.ok ? '' : outcome.message).toContain(
      'did not come back on 0.4.0, so it keeps 0.3.0',
    )
    expect(auto.quitAndInstall).not.toHaveBeenCalled()
  })

  it('keeps the devices the server reports in the snapshot', async () => {
    const device: UpdateDevice = {
      id: 'd1',
      name: 'Test Mac',
      version: '0.3.0',
      online: false,
      lastSeenAt: '2026-01-01T10:00:00.000Z',
    }
    const peer = fakePeer('0.3.0', undefined, [device])
    const { service } = readyService(peer)
    await service.check()
    expect(service.snapshot().devices).toEqual([device])
  })

  it('sends the joined devices first, then updates the server, then restarts the app', async () => {
    const device = joinedMac('0.3.0')
    const peer = fakePeer('0.3.0', undefined, [device], async () => [
      { device: 'd1', name: 'Test Mac', state: 'started' },
    ])
    const { auto, service } = readyService(peer)
    await service.check()

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })

    expect(peer.order).toEqual(['devices', 'server'])
    expect(peer.deviceCalls).toEqual(['0.4.0'])
    expect(auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('still updates the server and the app when one device fails, is busy, is offline, or is too old', async () => {
    const devices = ['a', 'b', 'c', 'd'].map((id) => ({
      ...joinedMac('0.3.0'),
      id,
      name: `Test ${id}`,
    }))
    const peer = fakePeer('0.3.0', undefined, devices, async () => [
      {
        device: 'a',
        name: 'Test a',
        state: 'failed',
        message: 'The server update failed: no network.',
      },
      {
        device: 'b',
        name: 'Test b',
        state: 'busy',
        workers: 2,
        message: 'busy: 2 Workers are running here.',
      },
      { device: 'c', name: 'Test c', state: 'queued' },
      {
        device: 'd',
        name: 'Test d',
        state: 'old',
        message: 'This needs a newer Maru on Test d. Update Maru there.',
      },
    ])
    const { auto, service } = readyService(peer)
    await service.check()

    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })

    expect(peer.calls).toEqual(['0.4.0'])
    expect(auto.quitAndInstall).toHaveBeenCalled()
    const results = Object.fromEntries(
      service.snapshot().devices.map((item) => [item.id, item.result]),
    )
    expect(results).toEqual({
      a: { state: 'failed', message: 'The server update failed: no network.' },
      b: { state: 'busy', workers: 2 },
      c: { state: 'queued' },
      d: { state: 'old' },
    })
  })

  it('does not stop the server or the app when the server cannot update devices at all', async () => {
    const peer = fakePeer('0.3.0', undefined, [joinedMac('0.3.0')], async () => {
      throw new Error('This needs a newer Classify Server. Update Classify Server.')
    })
    const { auto, service } = readyService(peer)
    await service.check()
    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    expect(peer.calls).toEqual(['0.4.0'])
    expect(auto.quitAndInstall).toHaveBeenCalled()
  })

  it('updates joined devices alone when the app and the server are current', async () => {
    const peer = fakePeer('0.3.0', undefined, [joinedMac('0.2.0')], async () => [
      { device: 'd1', name: 'Test Mac', state: 'started' },
    ])
    const { service } = readyService(peer)
    await service.check()
    await expect(service.updateDevices()).resolves.toEqual({ ok: true })
    expect(peer.deviceCalls).toEqual(['0.3.0'])
    expect(peer.calls).toEqual([])
    expect(service.snapshot().devices[0]?.result).toEqual({ state: 'updating' })
  })

  it('retries one device alone and shows its failure reason', async () => {
    const peer = fakePeer(
      '0.3.0',
      undefined,
      [joinedMac('0.2.0'), { ...joinedMac('0.2.0'), id: 'd2' }],
      async () => [{ device: 'd1', name: 'Test Mac', state: 'failed', message: 'no network' }],
    )
    const { service } = readyService(peer)
    await service.check()
    await service.updateDevice('d1')
    expect(peer.deviceCalls).toEqual(['0.3.0:d1'])
    const [first, second] = service.snapshot().devices
    expect(first?.result).toEqual({ state: 'failed', message: 'no network' })
    expect(second?.result).toBeUndefined()
  })

  it('drops a joined device from the plan once it reconnects on the target version', async () => {
    let devices: readonly UpdateDevice[] = [joinedMac('0.3.0')]
    const peer = { ...fakePeer('0.4.0'), devices: async () => devices }
    let deviceChanged: () => void = () => undefined
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.4.0',
      settings: memorySettings({ ...UPDATER_DEFAULTS, autoCheck: false }),
      createAutoUpdater: fakeUpdater,
      peer,
      onDeviceChange: (listener) => {
        deviceChanged = listener
        return () => {
          deviceChanged = () => undefined
        }
      },
    })
    const stop = service.start()
    await service.refreshServer()
    expect(service.snapshot().devices).toEqual([joinedMac('0.3.0')])
    devices = [joinedMac('0.4.0')]
    deviceChanged()
    await vi.waitFor(() => expect(service.snapshot().devices).toEqual([joinedMac('0.4.0')]))
    stop()
  })

  it('clears the row once the device reports the new version', async () => {
    let reported = '0.2.0'
    const peer = fakePeer('0.3.0', undefined, [], async () => [
      { device: 'd1', name: 'Test Mac', state: 'started' },
    ])
    peer.devices = async () => [joinedMac(reported)]
    const sleeps: number[] = []
    const clock: JointClock = {
      now: (() => {
        let at = 0
        return () => (at += 1000)
      })(),
      sleep: async (ms) => {
        sleeps.push(ms)
        if (sleeps.length === 2) reported = '0.3.0'
      },
    }
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => fakeUpdater(),
      peer,
      clock,
    })
    await service.refreshServer()
    await service.updateDevices()
    await vi.waitFor(() => expect(sleeps.length).toBe(2))
    await vi.waitFor(() => expect(service.snapshot().devices[0]?.result).toBeUndefined())
    expect(service.snapshot().devices[0]?.version).toBe('0.3.0')
  })

  it('shows a device that never comes back as failed', async () => {
    const peer = fakePeer('0.3.0', undefined, [joinedMac('0.2.0')], async () => [
      { device: 'd1', name: 'Test Mac', state: 'started' },
    ])
    const { service } = readyService(peer)
    await service.check()
    await service.updateDevices()
    await vi.waitFor(() =>
      expect(service.snapshot().devices[0]?.result).toEqual({
        state: 'failed',
        message: 'It did not come back on 0.3.0.',
      }),
    )
  })

  it('restarts the app alone when no server answers or it is already current', async () => {
    for (const peer of [fakePeer(null), fakePeer('0.4.0')]) {
      const { auto, service } = readyService(peer)
      await service.check()
      await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
      expect(peer.calls).toEqual([])
      expect(auto.quitAndInstall).toHaveBeenCalled()
    }
  })

  it('checks at once when the server turns out to be ahead of the app', async () => {
    for (const [version, checks] of [
      ['0.4.0', 1],
      ['0.2.0', 0],
      ['0.3.0', 0],
    ] as const) {
      const { auto, service } = readyService(fakePeer(version))
      const checkForUpdates = vi.spyOn(auto, 'checkForUpdates')
      await service.refreshServer()
      await vi.waitFor(() => expect(checkForUpdates).toHaveBeenCalledTimes(checks))
      await service.refreshServer()
      expect(checkForUpdates).toHaveBeenCalledTimes(checks)
    }
  })

  it('brings a server that is behind to the app version', async () => {
    const peer = fakePeer('0.2.0')
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      peer,
      clock: instantClock,
    })
    await service.refreshServer()
    expect(service.snapshot().server).toBe('0.2.0')
    await expect(service.updateServer()).resolves.toEqual({ ok: true })
    expect(peer.calls).toEqual(['0.3.0'])
    expect(service.snapshot().server).toBe('0.3.0')
  })
})

describe('joint update with Classify Server installed by this Mac app', () => {
  function ownServer(owns: boolean, daemon: string | null = null) {
    const update = vi.fn(async () => ({ ok: true }) as const)
    return { owns: () => owns, daemon: async () => daemon, update }
  }

  it('skips server.update for this Mac and still updates the joined devices and the app', async () => {
    const peer = fakePeer('0.3.0', undefined, [joinedMac('0.3.0')], async () => [
      { device: 'd1', name: 'Test Mac', state: 'started' },
    ])
    const auto = fakeUpdater()
    auto.checkForUpdates = async () => {
      auto.emit('update-downloaded', { version: '0.4.0' })
      return null
    }
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: () => auto,
      peer,
      ownServer: ownServer(true),
      clock: instantClock,
    })
    await service.check()
    await expect(service.restartToUpdate()).resolves.toEqual({ ok: true })
    expect(peer.order).toEqual(['devices'])
    expect(peer.calls).toEqual([])
    expect(auto.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('never lists this Mac’s own daemon as a device to update', async () => {
    const devices = [
      { ...joinedMac('0.3.0'), id: 'own' },
      { ...joinedMac('0.3.0'), id: 'other', name: 'Test other' },
    ]
    const peer = fakePeer('0.4.0', undefined, devices, async () => [
      {
        device: 'own',
        name: 'Test Mac',
        state: 'failed',
        message: 'Classify Server on this Mac updates with the Maru app.',
      },
      { device: 'other', name: 'Test other', state: 'failed', message: 'No network.' },
    ])
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.4.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      peer,
      ownServer: ownServer(false, 'own'),
      clock: instantClock,
    })
    await service.refreshServer()
    expect(service.snapshot().devices.map((item) => item.id)).toEqual(['other'])
    await service.updateDevices()
    expect(service.snapshot().devices.map((item) => [item.id, item.result])).toEqual([
      ['other', { state: 'failed', message: 'No network.' }],
    ])
  })

  it('runs the Mac plan instead of server.update when this Mac’s server is behind', async () => {
    const peer = fakePeer('0.2.0')
    const own = ownServer(true)
    const service = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.3.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      peer,
      ownServer: own,
      clock: instantClock,
    })
    await service.refreshServer()
    await expect(service.updateServer()).resolves.toEqual({ ok: true })
    expect(own.update).toHaveBeenCalledTimes(1)
    expect(peer.calls).toEqual([])
  })
})
