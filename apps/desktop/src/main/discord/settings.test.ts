import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DISCORD_PRESENCE_DEFAULTS } from '../../shared/discord-presence'
import { createDiscordPresenceSettingsStore } from './settings'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-discord-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('discord presence settings', () => {
  it('stays off until a save, then keeps that choice', async () => {
    const file = join(dir, 'discord-presence.json')
    const store = createDiscordPresenceSettingsStore(file)
    expect(store.current()).toEqual(DISCORD_PRESENCE_DEFAULTS)
    expect(await store.load()).toEqual({ enabled: true })

    await store.save({ enabled: true })
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ enabled: true })

    const restarted = createDiscordPresenceSettingsStore(file)
    expect(await restarted.load()).toEqual({ enabled: true })
  })

  it('ignores a broken file and refuses a bad save', async () => {
    const file = join(dir, 'discord-presence.json')
    await writeFile(file, '{ nope')
    const warnings: string[] = []
    const store = createDiscordPresenceSettingsStore(file, (message) => warnings.push(message))
    expect(await store.load()).toEqual({ enabled: true })
    expect(warnings).toEqual(['ignoring discord presence settings: not JSON'])
    await expect(store.save({ enabled: 'yes' } as unknown as { enabled: boolean })).rejects.toThrow(
      'on or off',
    )
    expect(store.current()).toEqual({ enabled: true })
  })
})
