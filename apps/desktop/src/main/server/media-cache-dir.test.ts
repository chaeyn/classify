import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mediaCacheDir, removeLegacyMediaCache, rosterCacheFile } from './media-cache-dir'

describe('mediaCacheDir', () => {
  it('uses the macOS caches folder for the bundle id', () => {
    expect(mediaCacheDir({ platform: 'darwin', home: '/Users/test-person', env: {} })).toBe(
      '/Users/test-person/Library/Caches/com.chaeyn.classify/server-media',
    )
  })

  it('uses the XDG cache folder on Linux and falls back to ~/.cache', () => {
    expect(
      mediaCacheDir({
        platform: 'linux',
        home: '/home/test-person',
        env: { XDG_CACHE_HOME: '/x' },
      }),
    ).toBe('/x/classify/server-media')
    expect(mediaCacheDir({ platform: 'linux', home: '/home/test-person', env: {} })).toBe(
      '/home/test-person/.cache/classify/server-media',
    )
  })

  it('places the roster cache beside the media cache in the per-app cache folder', () => {
    expect(rosterCacheFile({ platform: 'darwin', home: '/Users/test-person', env: {} })).toBe(
      '/Users/test-person/Library/Caches/com.chaeyn.classify/server-roster/roster.json',
    )
    expect(
      rosterCacheFile({
        platform: 'linux',
        home: '/home/test-person',
        env: { XDG_CACHE_HOME: '/x' },
      }),
    ).toBe('/x/classify/server-roster/roster.json')
    expect(rosterCacheFile({ platform: 'win32', home: 'C:\\Users\\test-person', env: {} })).toBe(
      'C:\\Users\\test-person\\AppData\\Local\\Classify\\Cache\\server-roster\\roster.json',
    )
  })

  it('uses LOCALAPPDATA on Windows and falls back to AppData\\Local', () => {
    expect(
      mediaCacheDir({
        platform: 'win32',
        home: 'C:\\Users\\test-person',
        env: { LOCALAPPDATA: 'D:\\Local' },
      }),
    ).toBe('D:\\Local\\Classify\\Cache\\server-media')
    expect(mediaCacheDir({ platform: 'win32', home: 'C:\\Users\\test-person', env: {} })).toBe(
      'C:\\Users\\test-person\\AppData\\Local\\Classify\\Cache\\server-media',
    )
  })
})

describe('removeLegacyMediaCache', () => {
  it('removes the old cache and keeps documents', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'classify-legacy-'))
    try {
      await mkdir(join(userData, 'server-media-cache'))
      await writeFile(join(userData, 'server-media-cache', 'a.png'), 'x')
      await mkdir(join(userData, 'documents'))
      await removeLegacyMediaCache(userData)
      await expect(stat(join(userData, 'server-media-cache'))).rejects.toThrow()
      await expect(stat(join(userData, 'documents'))).resolves.toBeTruthy()
      await expect(removeLegacyMediaCache(userData)).resolves.toBeUndefined()
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })
})
