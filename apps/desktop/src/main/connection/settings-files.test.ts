import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONNECTION_FILE, DEVICE_FILE, migrateSettingsFileNames } from './settings-files'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'classify-settings-'))
  dirs.push(dir)
  return dir
}

function put(path: string, text: string) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

describe('migrateSettingsFileNames', () => {
  it('renames the previous device and connection files when the new names are absent', () => {
    const dir = scratch()
    put(join(dir, 'gateway-device.json'), '{"device":1}')
    put(join(dir, 'gateway-connection.json'), '{"access":1}')

    migrateSettingsFileNames(dir)

    expect(readFileSync(join(dir, DEVICE_FILE), 'utf8')).toBe('{"device":1}')
    expect(readFileSync(join(dir, CONNECTION_FILE), 'utf8')).toBe('{"access":1}')
  })

  it('keeps an existing device file and does not overwrite it', () => {
    const dir = scratch()
    put(join(dir, 'gateway-device.json'), 'old')
    put(join(dir, DEVICE_FILE), 'new')

    migrateSettingsFileNames(dir)

    expect(readFileSync(join(dir, DEVICE_FILE), 'utf8')).toBe('new')
    expect(readFileSync(join(dir, 'gateway-device.json'), 'utf8')).toBe('old')
  })

  it('does nothing when the new names are already the only files', () => {
    const dir = scratch()
    put(join(dir, DEVICE_FILE), 'device')
    put(join(dir, CONNECTION_FILE), 'connection')

    migrateSettingsFileNames(dir)

    expect(readFileSync(join(dir, DEVICE_FILE), 'utf8')).toBe('device')
    expect(readFileSync(join(dir, CONNECTION_FILE), 'utf8')).toBe('connection')
  })
})
