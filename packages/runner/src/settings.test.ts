import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_LOCATION, NOTIFY_DEFAULTS, type WorkspacesSettings } from './model.js'
import { createWorkspacesStore, migrateSingleSource, settingsFromEnv } from './settings.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-workspaces-settings-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

const files = () => ({
  settings: join(dir, 'workspaces.json'),
  legacy: join(dir, 'runs-settings.json'),
  recent: join(dir, 'workspaces-recent.json'),
})

const withHost: WorkspacesSettings = {
  local: { session: 'maru-runs', root: '~/.maru/runs' },
  remotes: [{ host: 'test-box', session: 'maru-runs', root: '~/.maru/runs' }],
  defaultLocation: 'ssh:test-box' as WorkspacesSettings['defaultLocation'],
  ...NOTIFY_DEFAULTS,
}

describe('settingsFromEnv', () => {
  it('has only this computer when no host is set', () => {
    expect(settingsFromEnv({}).settings).toEqual({
      local: { session: 'maru-runs', root: '~/.maru/runs' },
      remotes: [],
      defaultLocation: LOCAL_LOCATION,
      ...NOTIFY_DEFAULTS,
    })
  })

  it('adds MARU_RUNS_HOST next to this computer and makes it the default', () => {
    expect(settingsFromEnv({ MARU_RUNS_HOST: 'test-box' })).toMatchObject({
      settings: withHost,
      fromEnv: ['MARU_RUNS_HOST'],
    })
    expect(
      settingsFromEnv({ MARU_RUNS_TMUX_SESSION: 'runs', MARU_RUNS_ROOT: '/srv/runs' }).settings
        .local,
    ).toEqual({ session: 'runs', root: '/srv/runs' })
  })

  it('ignores an unsafe environment instead of passing it to ssh', () => {
    expect(settingsFromEnv({ MARU_RUNS_HOST: '-oProxyCommand=sh' }).settings.remotes).toEqual([])
  })
})

describe('migrateSingleSource', () => {
  it('turns an ssh source into a remote host that stays the default', () => {
    expect(
      migrateSingleSource({
        kind: 'ssh',
        host: 'test-box',
        session: 'maru-runs',
        root: '~/.maru/runs',
      }),
    ).toEqual(withHost)
  })

  it('keeps a local source as this computer', () => {
    expect(
      migrateSingleSource({ kind: 'local', host: '', session: 'runs', root: '/srv/runs' }),
    ).toMatchObject({ local: { session: 'runs', root: '/srv/runs' }, remotes: [] })
  })
})

describe('workspaces store', () => {
  it('reads the old single-source file until settings are saved', async () => {
    await writeFile(
      files().legacy,
      JSON.stringify({ kind: 'ssh', host: 'test-box', session: 'maru-runs', root: '~/.maru/runs' }),
    )
    const store = createWorkspacesStore(files(), {})
    expect((await store.load()).settings).toEqual(withHost)

    const next = { ...withHost, defaultLocation: LOCAL_LOCATION }
    await store.save(next)

    expect((await store.load()).settings).toEqual(next)
    expect(JSON.parse(await readFile(files().settings, 'utf8'))).toEqual(next)
    expect((await stat(files().settings)).mode & 0o777).toBe(0o600)
  })

  it('uses the environment until settings are saved', async () => {
    const store = createWorkspacesStore(files(), { MARU_RUNS_ROOT: '/srv/runs' })
    expect(await store.load()).toMatchObject({
      settings: { local: { root: '/srv/runs' } },
      fromEnv: ['MARU_RUNS_ROOT'],
    })
  })

  it('falls back to the defaults when the file is broken or unsafe', async () => {
    const store = createWorkspacesStore(files(), {})
    await writeFile(files().settings, '{ nope')
    expect((await store.load()).settings.remotes).toEqual([])
    await writeFile(
      files().settings,
      JSON.stringify({
        ...withHost,
        remotes: [{ host: '-oProxyCommand=sh', session: 'm', root: '/x' }],
      }),
    )
    expect((await store.load()).settings.remotes).toEqual([])
  })

  it('remembers recent folders per location, newest first, without saving settings', async () => {
    const store = createWorkspacesStore(files(), { MARU_RUNS_HOST: 'test-box' })
    await Promise.all([
      store.remember(LOCAL_LOCATION, '~/one'),
      store.remember(LOCAL_LOCATION, '~/two'),
    ])
    await store.remember(LOCAL_LOCATION, '~/one')
    await store.remember('ssh:test-box' as never, '/srv/app')

    const loaded = await store.load()
    expect(loaded.recentFolders).toEqual({
      local: ['~/one', '~/two'],
      'ssh:test-box': ['/srv/app'],
    })
    expect(loaded.fromEnv).toEqual(['MARU_RUNS_HOST'])
    await expect(stat(files().settings)).rejects.toThrow()
  })

  it('drops recent folders of a removed host', async () => {
    const store = createWorkspacesStore(files(), {})
    await store.save(withHost)
    await store.remember('ssh:test-box' as never, '/srv/app')
    const saved = await store.save({ ...withHost, remotes: [], defaultLocation: LOCAL_LOCATION })
    expect(saved.recentFolders).toEqual({})
  })
})
