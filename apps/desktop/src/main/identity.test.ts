import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_NAME, MIGRATION_MARKER, migrateUserData, userDataDir } from './identity'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function appData() {
  const dir = mkdtempSync(join(tmpdir(), 'maru-appdata-'))
  dirs.push(dir)
  return dir
}

function put(path: string, text = '{}', mtimeMs?: number) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  if (mtimeMs !== undefined) {
    const stamp = new Date(mtimeMs)
    utimesSync(path, stamp, stamp)
  }
}

describe('userDataDir', () => {
  it('is a plain Classify folder under the platform app data folder', () => {
    expect(APP_NAME).toBe('Classify')
    expect(userDataDir('/home/test/.config')).toBe('/home/test/.config/Classify')
  })
})

describe('migrateUserData', () => {
  it('copies Maru files and Local Storage from Maru into Classify, writes the marker, and keeps Maru intact', () => {
    const root = appData()
    const old = join(root, 'Maru')
    const stamp = Date.UTC(2026, 11, 20, 12, 0, 0)
    put(join(old, 'gateway-device.json'), '{"device":1}', stamp)
    put(join(old, 'gateway-connection.json'), '{"url":"wss://example.com"}', stamp)
    put(join(old, 'runs-settings.json'), '{"runs":1}', stamp)
    put(join(old, 'approvals-audit.jsonl'), 'line\n', stamp)
    put(join(old, 'audit', 'runs.jsonl'), 'run\n', stamp)
    put(join(old, 'logs', 'main.log'), 'old log\n', stamp)
    put(join(old, 'Local Storage', 'leveldb', 'CURRENT'), 'MANIFEST-000001\n', stamp)
    put(join(old, 'Cache', 'data_0'), 'chromium', stamp)

    const target = userDataDir(root)
    expect(migrateUserData(root, target)).toEqual({
      from: old,
      copied: [
        'gateway-device.json',
        'gateway-connection.json',
        'runs-settings.json',
        'approvals-audit.jsonl',
        'audit',
        'logs',
        'Local Storage',
      ],
    })
    expect(readFileSync(join(target, 'device.json'), 'utf8')).toBe('{"device":1}')
    expect(readFileSync(join(target, 'connection.json'), 'utf8')).toBe(
      '{"url":"wss://example.com"}',
    )
    expect(existsSync(join(target, 'gateway-device.json'))).toBe(false)
    expect(existsSync(join(target, 'gateway-connection.json'))).toBe(false)
    expect(readFileSync(join(target, 'audit', 'runs.jsonl'), 'utf8')).toBe('run\n')
    expect(readFileSync(join(target, 'Local Storage', 'leveldb', 'CURRENT'), 'utf8')).toBe(
      'MANIFEST-000001\n',
    )
    expect(Math.trunc(statSync(join(target, 'device.json')).mtimeMs / 1000)).toBe(
      Math.trunc(stamp / 1000),
    )
    expect(readdirSync(target)).not.toContain('Cache')
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(true)
    const marker = JSON.parse(readFileSync(join(target, MIGRATION_MARKER), 'utf8')) as {
      from: string
      at: string
    }
    expect(marker.from).toBe(old)
    expect(typeof marker.at).toBe('string')
    expect(readFileSync(join(old, 'gateway-device.json'), 'utf8')).toBe('{"device":1}')
  })

  it('copies desktop config files and migrates from a Maru folder that only has maru-server.json', () => {
    const root = appData()
    const legacy = join(root, 'Maru')
    const stamp = Date.UTC(2026, 11, 21, 10, 0, 0)
    const configs = [
      'maru-server.json',
      'maru-server-prefs.json',
      'maru-server-handover.json',
      'language.json',
      'notifications.json',
      'updater-settings.json',
      'workspace-layout.json',
      'workspaces-recent.json',
      'browser-history.json',
      'setup-check.json',
    ]
    for (const file of configs) put(join(legacy, file), `{"file":"${file}"}`, stamp)

    const target = userDataDir(root)
    expect(migrateUserData(root, target)).toEqual({ from: legacy, copied: configs })
    for (const file of configs) {
      expect(readFileSync(join(target, file), 'utf8')).toBe(`{"file":"${file}"}`)
    }
  })

  it('overwrites a stale pre-rename Classify folder when Maru has newer activity outside identity files', () => {
    const root = appData()
    const target = userDataDir(root)
    const staleStamp = Date.UTC(2026, 11, 17, 0, 0, 0)
    const deviceStamp = Date.UTC(2026, 11, 21, 0, 0, 0)
    const activityStamp = Date.UTC(2026, 11, 21, 12, 0, 0)
    put(join(target, 'device.json'), '{"device":"stale"}', deviceStamp)
    put(join(target, 'connection.json'), '{"url":"wss://stale.example.com"}', staleStamp)
    put(join(target, 'workspace-layout.json'), '{"layout":"stale"}', staleStamp)
    put(join(target, 'browser-history.json'), '[]', staleStamp)
    put(join(target, 'logs', 'main.log'), 'stale log\n', staleStamp)

    const legacy = join(root, 'Maru')
    put(join(legacy, 'device.json'), '{"device":"active"}', staleStamp)
    put(join(legacy, 'connection.json'), '{"url":"wss://active.example.com"}', staleStamp)
    put(join(legacy, 'workspace-layout.json'), '{"layout":"active"}', activityStamp)
    put(join(legacy, 'browser-history.json'), '[{"url":"https://example.com"}]', activityStamp)
    put(join(legacy, 'logs', 'main.log'), 'active log\n', activityStamp)

    expect(migrateUserData(root, target)).toEqual({
      from: legacy,
      copied: [
        'device.json',
        'connection.json',
        'logs',
        'workspace-layout.json',
        'browser-history.json',
      ],
    })
    expect(readFileSync(join(target, 'device.json'), 'utf8')).toBe('{"device":"active"}')
    expect(readFileSync(join(target, 'workspace-layout.json'), 'utf8')).toBe('{"layout":"active"}')
    expect(readFileSync(join(target, 'logs', 'main.log'), 'utf8')).toBe('active log\n')
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(true)
    expect(readFileSync(join(legacy, 'device.json'), 'utf8')).toBe('{"device":"active"}')
  })

  it('keeps the Classify folder when its activity is newer than Maru', () => {
    const root = appData()
    const target = userDataDir(root)
    const oldStamp = Date.UTC(2026, 11, 17, 0, 0, 0)
    const newStamp = Date.UTC(2026, 11, 21, 12, 0, 0)
    put(join(target, 'device.json'), '{"device":"classify"}', newStamp)
    put(join(target, 'workspace-layout.json'), '{"layout":"classify"}', newStamp)

    const legacy = join(root, 'Maru')
    put(join(legacy, 'device.json'), '{"device":"maru"}', oldStamp)
    put(join(legacy, 'workspace-layout.json'), '{"layout":"maru"}', oldStamp)

    expect(migrateUserData(root, target)).toEqual({ from: null, copied: [] })
    expect(readFileSync(join(target, 'device.json'), 'utf8')).toBe('{"device":"classify"}')
    expect(readFileSync(join(target, 'workspace-layout.json'), 'utf8')).toBe(
      '{"layout":"classify"}',
    )
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(true)
  })

  it('overwrites a stale pre-rename Classify folder when migrating active Maru data', () => {
    const root = appData()
    const target = userDataDir(root)
    const staleStamp = Date.UTC(2026, 11, 17, 0, 0, 0)
    const activeStamp = Date.UTC(2026, 11, 21, 0, 0, 0)
    put(join(target, 'device.json'), '{"device":"stale"}', staleStamp)
    put(join(target, 'connection.json'), '{"url":"wss://stale.example.com"}', staleStamp)
    put(join(target, 'runs-settings.json'), '{"stale":true}', staleStamp)
    put(join(target, 'Local Storage', 'leveldb', 'CURRENT'), 'STALE\n', staleStamp)

    const legacy = join(root, 'Maru')
    put(join(legacy, 'device.json'), '{"device":"active"}', activeStamp)
    put(join(legacy, 'connection.json'), '{"url":"wss://active.example.com"}', activeStamp)
    put(join(legacy, 'Local Storage', 'leveldb', 'CURRENT'), 'ACTIVE\n', activeStamp)

    expect(migrateUserData(root, target)).toEqual({
      from: legacy,
      copied: ['device.json', 'connection.json', 'Local Storage'],
    })
    expect(readFileSync(join(target, 'device.json'), 'utf8')).toBe('{"device":"active"}')
    expect(readFileSync(join(target, 'connection.json'), 'utf8')).toBe(
      '{"url":"wss://active.example.com"}',
    )
    expect(existsSync(join(target, 'runs-settings.json'))).toBe(false)
    expect(readFileSync(join(target, 'Local Storage', 'leveldb', 'CURRENT'), 'utf8')).toBe(
      'ACTIVE\n',
    )
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(true)
    expect(readFileSync(join(legacy, 'device.json'), 'utf8')).toBe('{"device":"active"}')
  })

  it('is a no-op on second launch after the marker exists and preserves newer Classify edits', () => {
    const root = appData()
    const legacy = join(root, 'Maru')
    const target = userDataDir(root)
    put(join(legacy, 'device.json'), '{"device":"maru"}')
    expect(migrateUserData(root, target).from).toBe(legacy)

    put(join(target, 'device.json'), '{"device":"classify-edited"}')
    expect(migrateUserData(root, target)).toEqual({ from: null, copied: [] })
    expect(readFileSync(join(target, 'device.json'), 'utf8')).toBe('{"device":"classify-edited"}')
    expect(readFileSync(join(legacy, 'device.json'), 'utf8')).toBe('{"device":"maru"}')
  })

  it('falls back to the older @chaeyn/classify-desktop and @maru/desktop folders', () => {
    const root = appData()
    const target = userDataDir(root)
    put(join(root, '@maru', 'desktop', 'runs-settings.json'))
    expect(migrateUserData(root, target)).toEqual({
      from: join(root, '@maru', 'desktop'),
      copied: ['runs-settings.json'],
    })
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(true)
  })

  it('does not overwrite an existing Classify folder from pre-Maru legacy folders', () => {
    const root = appData()
    put(join(root, '@chaeyn', 'maru-desktop', 'gateway-device.json'), 'old')
    put(join(userDataDir(root), 'gateway-device.json'), 'new')
    expect(migrateUserData(root, userDataDir(root))).toEqual({ from: null, copied: [] })
    expect(readFileSync(join(userDataDir(root), 'device.json'), 'utf8')).toBe('new')
    expect(existsSync(join(userDataDir(root), 'gateway-device.json'))).toBe(false)
  })

  it('does nothing on a fresh install and writes no spurious marker', () => {
    const root = appData()
    const target = userDataDir(root)
    expect(migrateUserData(root, target)).toEqual({ from: null, copied: [] })
    expect(existsSync(join(target, MIGRATION_MARKER))).toBe(false)
  })
})
