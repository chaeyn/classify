import { cpSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { APP_NAME, userDataDir } from './appInfo'

export { APP_NAME, userDataDir }
import {
  CONNECTION_FILE,
  DEVICE_FILE,
  LEGACY_SETTINGS_FILES,
  migrateSettingsFileNames,
} from './connection/settings-files'

const LEGACY_DIRS = [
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

export type Migration = { from: string | null; copied: string[] }

export function migrateUserData(appData: string, target: string): Migration {
  const done = (result: Migration): Migration => {
    migrateSettingsFileNames(target)
    return result
  }
  if (MARU_ENTRIES.some((entry) => existsSync(join(target, entry))))
    return done({ from: null, copied: [] })
  for (const parts of LEGACY_DIRS) {
    const from = join(appData, ...parts)
    const present = MARU_ENTRIES.filter((entry) => existsSync(join(from, entry)))
    if (present.length === 0) continue
    for (const entry of present) {
      cpSync(join(from, entry), join(target, entry), {
        recursive: true,
        force: false,
        errorOnExist: false,
        preserveTimestamps: true,
      })
    }
    return done({ from, copied: present })
  }
  return done({ from: null, copied: [] })
}
