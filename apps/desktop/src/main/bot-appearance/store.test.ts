import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBotAppearanceStore } from './store'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-bot-appearance-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('bot appearance store', () => {
  it('moves a file written under the old name on first read', async () => {
    const legacy = join(dir, 'agent-appearance.json')
    const file = join(dir, 'bot-appearance.json')
    await writeFile(
      legacy,
      JSON.stringify({
        agents: { main: { avatarId: 'square', colorSlot: 3, displayName: 'Chief' } },
      }),
    )
    const store = createBotAppearanceStore(file, legacy)
    expect(await store.load()).toEqual({
      main: { avatarId: 'square', colorSlot: 3, displayName: 'Chief' },
    })
    await expect(stat(legacy)).rejects.toThrow()
    await expect(stat(file)).resolves.toBeTruthy()
  })

  it('starts empty, saves an override, and clears it', async () => {
    const file = join(dir, 'bot-appearance.json')
    const store = createBotAppearanceStore(file)
    expect(await store.load()).toEqual({})

    await store.set('main', { avatarId: 'square', colorSlot: 3, displayName: 'Chief' })
    expect(await store.load()).toEqual({
      main: { avatarId: 'square', colorSlot: 3, displayName: 'Chief' },
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      agents: { main: { avatarId: 'square', colorSlot: 3, displayName: 'Chief' } },
    })
    expect((await stat(file)).mode & 0o777).toBe(0o600)

    await store.set('main', null)
    expect(await store.load()).toEqual({})
  })

  it('ignores a broken file', async () => {
    const file = join(dir, 'bot-appearance.json')
    await writeFile(file, '{ nope')
    expect(await createBotAppearanceStore(file).load()).toEqual({})
  })
})
