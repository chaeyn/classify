import { join, posix, win32 } from 'node:path'
import { rm } from 'node:fs/promises'

const BUNDLE_ID = 'com.chaeyn.classify'
const LEGACY_DIR = 'server-media-cache'
const SUBDIR = 'server-media'
const ROSTER_DIR = 'server-roster'
const ROSTER_FILE = 'roster.json'

type CacheDirInput = {
  platform: NodeJS.Platform
  home: string
  env: Readonly<Record<string, string | undefined>>
}

export function mediaCacheDir({ platform, home, env }: CacheDirInput): string {
  if (platform === 'darwin') return posix.join(home, 'Library', 'Caches', BUNDLE_ID, SUBDIR)
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA?.trim() || win32.join(home, 'AppData', 'Local')
    return win32.join(base, 'Classify', 'Cache', SUBDIR)
  }
  const base = env.XDG_CACHE_HOME?.trim() || posix.join(home, '.cache')
  return posix.join(base, 'classify', SUBDIR)
}

export function rosterCacheFile(input: CacheDirInput): string {
  if (input.platform === 'win32') {
    const base = input.env.LOCALAPPDATA?.trim() || win32.join(input.home, 'AppData', 'Local')
    return win32.join(base, 'Classify', 'Cache', ROSTER_DIR, ROSTER_FILE)
  }
  return posix.join(posix.dirname(mediaCacheDir(input)), ROSTER_DIR, ROSTER_FILE)
}

export async function removeLegacyMediaCache(userData: string): Promise<void> {
  await rm(join(userData, LEGACY_DIR), { recursive: true, force: true })
}
