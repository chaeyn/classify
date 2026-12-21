import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

const MARU_ENTRIES = [
  DEVICE_FILE,
  CONNECTION_FILE,
  ...LEGACY_SETTINGS_FILES,
  'runs-settings.json',
  'approvals-audit.jsonl',
  'audit',
  'logs',
]

const COPY_ENTRIES = [...MARU_ENTRIES, 'Local Storage']
const IDENTITY_FILES = [DEVICE_FILE, CONNECTION_FILE, ...LEGACY_SETTINGS_FILES]
const DEVICE_FILES = [DEVICE_FILE, 'gateway-device.json']

export type Migration = { from: string | null; copied: string[] }

function newestIdentityMtime(dir: string): number | null {
  let newest: number | null = null
  for (const file of IDENTITY_FILES) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    const mtime = statSync(path).mtimeMs
    if (newest === null || mtime > newest) newest = mtime
  }
  return newest
}

function shouldOverwriteTarget(from: string, isMaruDir: boolean, target: string): boolean {
  if (!isMaruDir) return false
  if (!DEVICE_FILES.some((file) => existsSync(join(target, file)))) return true
  const sourceMtime = newestIdentityMtime(from)
  const targetMtime = newestIdentityMtime(target)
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

  const targetHasEntries = MARU_ENTRIES.some((entry) => existsSync(join(target, entry)))

  for (const parts of LEGACY_DIRS) {
    const from = join(appData, ...parts)
    if (!MARU_ENTRIES.some((entry) => existsSync(join(from, entry)))) continue
    const isMaruDir = parts.length === 1 && parts[0] === 'Maru'
    if (targetHasEntries && !shouldOverwriteTarget(from, isMaruDir, target)) {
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
