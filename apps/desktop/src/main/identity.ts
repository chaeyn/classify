import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { APP_NAME, userDataDir } from './appInfo'

export { APP_NAME, userDataDir }
import {
  CONNECTION_FILE,
  DEVICE_FILE,
  LEGACY_SETTINGS_FILES,
  migrateSettingsFileNames,
} from './connection/settings-files'

export const MIGRATION_MARKER = '.migrated-from-maru'

const LEGACY_DIRS: readonly (readonly string[])[] = [
  ['Maru'],
  ['@chaeyn', 'maru-desktop'],
  ['@maru', 'desktop'],
]

const IDENTITY_FILES = [DEVICE_FILE, CONNECTION_FILE, ...LEGACY_SETTINGS_FILES, 'maru-server.json']

const CLASSIFY_ENTRIES = [
  ...IDENTITY_FILES,
  'runs-settings.json',
  'approvals-audit.jsonl',
  'audit',
  'logs',
]

const COPY_ENTRIES = [
  ...CLASSIFY_ENTRIES,
  'maru-server-prefs.json',
  'maru-server-handover.json',
  'language.json',
  'notifications.json',
  'updater-settings.json',
  'workspace-layout.json',
  'workspaces-recent.json',
  'browser-history.json',
  'setup-check.json',
  'Local Storage',
]

const ACTIVITY_ENTRIES = [
  ...CLASSIFY_ENTRIES,
  'workspace-layout.json',
  'browser-history.json',
  'logs/main.log',
]

const DEVICE_FILES = [DEVICE_FILE, 'gateway-device.json']

export type Migration = { from: string | null; copied: string[] }

function newestFileMtime(path: string): number | null {
  if (!existsSync(path)) return null
  let info
  try {
    info = statSync(path)
  } catch {
    return null
  }
  if (!info.isDirectory()) return info.mtimeMs
  let newest: number | null = null
  let children: string[]
  try {
    children = readdirSync(path)
  } catch {
    return null
  }
  for (const child of children) {
    const mtime = newestFileMtime(join(path, child))
    if (mtime !== null && (newest === null || mtime > newest)) newest = mtime
  }
  return newest
}

function newestActivityMtime(dir: string): number | null {
  let newest: number | null = null
  for (const entry of ACTIVITY_ENTRIES) {
    const mtime = newestFileMtime(join(dir, entry))
    if (mtime !== null && (newest === null || mtime > newest)) newest = mtime
  }
  return newest
}

function shouldOverwriteTarget(from: string, isLegacyAppDir: boolean, target: string): boolean {
  if (!isLegacyAppDir) return false
  if (!DEVICE_FILES.some((file) => existsSync(join(target, file)))) return true
  const sourceMtime = newestActivityMtime(from)
  const targetMtime = newestActivityMtime(target)
  return sourceMtime !== null && (targetMtime === null || sourceMtime >= targetMtime)
}

function writeMarker(markerPath: string, from: string | null): void {
  writeFileSync(markerPath, `${JSON.stringify({ from, at: new Date().toISOString() })}\n`)
}

export function migrateUserData(appData: string, target: string): Migration {
  const done = (result: Migration): Migration => {
    migrateSettingsFileNames(target)
    return result
  }
  const markerPath = join(target, MIGRATION_MARKER)
  if (existsSync(markerPath)) return done({ from: null, copied: [] })

  const targetHasEntries = CLASSIFY_ENTRIES.some((entry) => existsSync(join(target, entry)))

  for (const parts of LEGACY_DIRS) {
    const from = join(appData, ...parts)
    if (!CLASSIFY_ENTRIES.some((entry) => existsSync(join(from, entry)))) continue
    const isLegacyAppDir = parts.length === 1 && parts[0] === 'Maru'
    if (targetHasEntries && !shouldOverwriteTarget(from, isLegacyAppDir, target)) {
      writeMarker(markerPath, null)
      return done({ from: null, copied: [] })
    }
    mkdirSync(target, { recursive: true })
    if (targetHasEntries) {
      for (const entry of COPY_ENTRIES) {
        rmSync(join(target, entry), { recursive: true, force: true })
      }
    }
    const copied = COPY_ENTRIES.filter((entry) => existsSync(join(from, entry)))
    for (const entry of copied) {
      cpSync(join(from, entry), join(target, entry), {
        recursive: true,
        force: true,
        preserveTimestamps: true,
      })
    }
    writeMarker(markerPath, from)
    return done({ from, copied })
  }

  if (targetHasEntries) writeMarker(markerPath, null)
  return done({ from: null, copied: [] })
}
