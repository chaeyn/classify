import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NOTIFICATION_DEFAULTS } from '../../shared/notifications'
import { createNotificationSettingsStore } from './settings'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-notifications-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('notification settings store', () => {
  it('starts with the defaults and keeps a saved change across restarts', async () => {
    const file = join(dir, 'notifications.json')
    const store = createNotificationSettingsStore(file, () => undefined)
    expect(store.current()).toEqual(NOTIFICATION_DEFAULTS)
    expect(await store.load()).toEqual(NOTIFICATION_DEFAULTS)

    const saved = { ...NOTIFICATION_DEFAULTS, sound: false, mutedBots: ['chief'] }
    await store.save(saved)
    expect(store.current()).toEqual(saved)
    expect((await stat(file)).mode & 0o777).toBe(0o600)

    const restarted = createNotificationSettingsStore(file, () => undefined)
    expect(await restarted.load()).toEqual(saved)
    expect(restarted.current()).toEqual(saved)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(saved)
  })

  it('falls back to the defaults for a broken file and says why', async () => {
    const file = join(dir, 'notifications.json')
    await writeFile(file, '{ nope')
    const warnings: string[] = []
    const store = createNotificationSettingsStore(file, (message) => warnings.push(message))
    expect(await store.load()).toEqual(NOTIFICATION_DEFAULTS)
    expect(warnings).toHaveLength(1)
  })

  it('refuses to save settings that do not parse', async () => {
    const store = createNotificationSettingsStore(join(dir, 'n.json'), () => undefined)
    const bad = {
      ...NOTIFICATION_DEFAULTS,
      enabled: 'yes',
    } as unknown as typeof NOTIFICATION_DEFAULTS
    await expect(store.save(bad)).rejects.toThrow()
    expect(store.current()).toEqual(NOTIFICATION_DEFAULTS)
  })
})
