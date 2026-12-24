import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_LOCATION,
  NOTIFY_DEFAULTS,
  PLACE_DEFAULTS,
  type WorkspacesSettings,
} from '../../shared/runs'
import { SETUP_CHANNELS } from '../../shared/setup'
import { registerSetupIpc } from './ipc'
import { createSetupPrefsStore } from './prefs'

const SETTINGS: WorkspacesSettings = {
  local: PLACE_DEFAULTS.local,
  remotes: [],
  defaultLocation: LOCAL_LOCATION,
  ...NOTIFY_DEFAULTS,
}

function setup(pairedServer: string | null = null) {
  const root = mkdtempSync(join(tmpdir(), 'classify-setup-'))
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    },
  }
  const clipboard = { writeText: vi.fn() }
  const workspaces = {
    load: async () => ({ settings: SETTINGS, recentFolders: {}, fromEnv: [] as const }),
    save: async () => ({ settings: SETTINGS, recentFolders: {}, fromEnv: [] as const }),
    remember: async () => undefined,
  }
  const prefs = createSetupPrefsStore(join(root, 'setup-check.json'))
  const contents = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() }
  const pairAt = vi.fn(async () => ({
    ok: false as const,
    error: 'The pairing code is unknown, used, or expired.',
  }))
  const dispose = registerSetupIpc({
    window: { webContents: contents } as never,
    deps: {
      ipcMain: ipcMain as never,
      clipboard,
      workspaces: workspaces as never,
      prefs,
      userData: root,
      env: { ...process.env, HOME: root },
      installScript: null,
      deviceName: 'Maru (desktop)',
      pairedServer: () => pairedServer,
      pair: async () => ({ ok: false, error: 'not in tests' }),
      pairAt,
    },
  })

  async function invoke(channel: string, ...args: unknown[]) {
    const fn = handlers.get(channel)
    if (!fn) throw new Error(`missing ${channel}`)
    return fn({ sender: contents, senderFrame: contents.mainFrame }, ...args)
  }

  return { root, dispose, invoke, clipboard, prefs, pairAt, contents }
}

describe('setup ipc', () => {
  it('returns a snapshot with local tools and allows copying a command', async () => {
    const t = setup()
    try {
      const snapshot = (await t.invoke(SETUP_CHANNELS.snapshot)) as {
        locations: { location: string; rows: { id: string }[] }[]
        homebrewInstallCommand: string
      }
      expect(snapshot.locations[0]?.location).toBe(LOCAL_LOCATION)
      expect(snapshot.locations[0]?.rows.some((row) => row.id === 'tmux')).toBe(true)
      expect(snapshot.homebrewInstallCommand).toContain('Homebrew/install')

      await t.invoke(SETUP_CHANNELS.copy, 'brew install tmux')
      expect(t.clipboard.writeText).toHaveBeenCalledWith('brew install tmux')

      await t.invoke(SETUP_CHANNELS.dismiss)
      expect(t.prefs.load().dismissedAt).not.toBeNull()
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('opens Get started on a new install and keeps how it was closed', async () => {
    const t = setup()
    try {
      expect(await t.invoke(SETUP_CHANNELS.getStarted)).toEqual({
        flowVersion: 2,
        closedAt: null,
        outcome: null,
      })
      await expect(t.invoke(SETUP_CHANNELS.closeGetStarted, 'later')).rejects.toThrow(
        'Unknown outcome.',
      )
      const closed = (await t.invoke(SETUP_CHANNELS.closeGetStarted, 'dismissed')) as {
        closedAt: number | null
        outcome: string | null
      }
      expect(closed.outcome).toBe('dismissed')
      expect(closed.closedAt).not.toBeNull()
      expect(await t.invoke(SETUP_CHANNELS.closeGetStarted, 'completed')).toEqual(closed)

      await t.invoke(SETUP_CHANNELS.dismiss)
      expect(t.prefs.load().getStarted).toEqual(closed)

      expect(await t.invoke(SETUP_CHANNELS.reopenGetStarted)).toMatchObject({ closedAt: null })
      expect(t.prefs.load().dismissedAt).not.toBeNull()
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('never opens Get started on an install that is already paired', async () => {
    const t = setup('ws://127.0.0.1:8787')
    try {
      expect(await t.invoke(SETUP_CHANNELS.getStarted)).toMatchObject({ outcome: 'completed' })
      expect(t.prefs.load().getStarted.closedAt).not.toBeNull()
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('refuses a Classify Server install on a location that is not configured', async () => {
    const t = setup()
    try {
      expect(await t.invoke(SETUP_CHANNELS.serverInstall, 'ssh:test-box')).toEqual({
        kind: 'failed',
        reason: 'That location is not configured.',
      })
      expect(await t.invoke(SETUP_CHANNELS.serverInstall, 42)).toEqual({
        kind: 'failed',
        reason: 'Unknown location.',
      })
      await t.invoke(SETUP_CHANNELS.serverCancel)
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('rejects install commands outside the catalog', async () => {
    const t = setup()
    try {
      const result = await t.invoke(SETUP_CHANNELS.install, {
        location: LOCAL_LOCATION,
        command: 'rm -rf /',
      })
      expect(result).toEqual({
        ok: false,
        reason: 'That install command is not in the Setup check catalog.',
      })
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('lists the ssh config hosts without patterns', async () => {
    const t = setup()
    try {
      mkdirSync(join(t.root, '.ssh'))
      writeFileSync(join(t.root, '.ssh', 'config'), 'Host test-box\nHost *\n')
      expect(await t.invoke(SETUP_CHANNELS.placeHosts)).toEqual(['test-box'])
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })

  it('pairs an address place and reports the stage that failed', async () => {
    const t = setup()
    try {
      const place = { kind: 'address', url: 'wss://classify.example.com', code: 'test-code' }
      expect(await t.invoke(SETUP_CHANNELS.place, place, 'check')).toEqual({
        kind: 'failed',
        stage: 'connect',
        reason: 'The pairing code is unknown, used, or expired.',
      })
      expect(t.pairAt).toHaveBeenCalledWith(
        { kind: 'address', url: 'wss://classify.example.com' },
        'test-code',
      )
      expect(t.contents.send).toHaveBeenCalledWith(SETUP_CHANNELS.placeEvent, {
        kind: 'stage',
        stage: 'connect',
      })
      expect(
        await t.invoke(SETUP_CHANNELS.place, { kind: 'ssh', host: '-oProxy' }, 'check'),
      ).toEqual({
        kind: 'failed',
        stage: 'check',
        reason: 'An ssh host has letters, digits, and . _ - @ : only.',
      })
    } finally {
      t.dispose()
      rmSync(t.root, { recursive: true, force: true })
    }
  })
})
