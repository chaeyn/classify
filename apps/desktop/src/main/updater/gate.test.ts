import { describe, expect, it } from 'vitest'
import type { UpdateEligibility } from '../../shared/updater'
import { createUpdaterService, type AutoUpdaterLike } from './service'
import type { UpdaterSettingsStore } from './settings'
import type { SupportManifest } from './feed'

const signedMac: UpdateEligibility = {
  isPackaged: true,
  platform: 'darwin',
  isCodeSigned: true,
}

function memorySettings(): UpdaterSettingsStore {
  const value = { autoCheck: true, channel: 'stable' as const }
  return {
    async load() {
      return value
    },
    async save(settings) {
      return settings
    },
  }
}

function fakeUpdater(): AutoUpdaterLike {
  return {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: false,
    setFeedURL() {},
    async checkForUpdates() {
      return null
    },
    async downloadUpdate() {
      return []
    },
    quitAndInstall() {},
    on() {},
    removeAllListeners() {},
  }
}

const floor = (minSupported: string, latest = '0.1.2'): SupportManifest => ({
  latest,
  minSupported,
  text: 'Update text.',
})

describe('update gate', () => {
  it('forces, offers, or hides from the manifest', async () => {
    const forced = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('0.1.1'),
    })
    await forced.check()
    expect(forced.snapshot().gate).toEqual({
      kind: 'forced',
      latest: '0.1.2',
      text: 'Update text.',
    })

    const optional = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.1',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('0.1.0'),
    })
    await optional.check()
    expect(optional.snapshot().gate.kind).toBe('optional')

    const current = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.2',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('0.1.0'),
    })
    await current.check()
    expect(current.snapshot().gate).toEqual({ kind: 'hidden' })
  })

  it('stays hidden when the feed cannot be read and on an unsigned build', async () => {
    const offline = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => {
        throw new Error('offline')
      },
    })
    await offline.check()
    expect(offline.snapshot().gate).toEqual({ kind: 'hidden' })
    expect(offline.snapshot().status.kind).not.toBe('disabled')

    const unsigned = createUpdaterService({
      eligibility: { ...signedMac, isCodeSigned: false },
      currentVersion: '0.1.0',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('9.0.0', '9.0.1'),
    })
    await unsigned.check()
    expect(unsigned.snapshot().gate).toEqual({ kind: 'hidden' })
    expect(unsigned.snapshot().status).toEqual({ kind: 'disabled', reason: 'unsigned' })
  })

  it('keeps the notes of the running version once it is the latest release', async () => {
    const seen: string[] = []
    const current = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.2',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('0.1.0'),
    })
    current.onChange((snapshot) => seen.push(snapshot.releaseNotes))
    await current.check()
    expect(current.snapshot().releaseNotes).toBe('Update text.')
    expect(seen).toContain('Update text.')

    const behind = createUpdaterService({
      eligibility: signedMac,
      currentVersion: '0.1.1',
      settings: memorySettings(),
      createAutoUpdater: fakeUpdater,
      readManifest: async () => floor('0.1.0'),
    })
    await behind.check()
    expect(behind.snapshot().releaseNotes).toBe('')
  })
})
