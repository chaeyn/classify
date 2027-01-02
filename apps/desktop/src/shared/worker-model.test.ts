import { describe, expect, it } from 'vitest'
import type { WorkerModelDefault, WorkerTaskTables } from './jobs'
import { resolveWorkerModelDefault, workerDefaultModelFor } from './worker-model'

function tasks(
  change: Partial<Record<keyof WorkerTaskTables, WorkerTaskTables[keyof WorkerTaskTables]['model']>> = {},
): WorkerTaskTables {
  const tier = (model: WorkerTaskTables['default']['model']) => ({ model })
  return {
    default: tier(change.default ?? null),
    fast: tier(change.fast ?? null),
    standard: tier(change.standard ?? null),
    deep: tier(change.deep ?? null),
    visual: tier(change.visual ?? null),
  }
}

const WORKSPACE = (target: string, model?: string, engine?: string): WorkerModelDefault => ({
  scope: 'workspace',
  target,
  ...(model === undefined ? {} : { model }),
  ...(engine === undefined ? {} : { engine }),
})

const BOT = (target: string, model?: string, engine?: string): WorkerModelDefault => ({
  scope: 'bot',
  target,
  ...(model === undefined ? {} : { model }),
  ...(engine === undefined ? {} : { engine }),
})

describe('workerDefaultModelFor', () => {
  it('prefers the workspace default covering the folder over the bot default', () => {
    const defaults = [
      WORKSPACE('/work', 'workspace-model'),
      BOT('chief', 'bot-model'),
    ]
    expect(workerDefaultModelFor(defaults, 'chief', '/work')).toBe('workspace-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/work/app')).toBe('workspace-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/personal')).toBe('bot-model')
  })

  it('picks the most specific covering workspace default', () => {
    const defaults = [
      WORKSPACE('/work', 'workspace-model'),
      WORKSPACE('/work/apps', 'apps-model'),
      BOT('chief', 'bot-model'),
    ]
    expect(workerDefaultModelFor(defaults, 'chief', '/work/apps/desktop')).toBe('apps-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/work/docs')).toBe('workspace-model')
  })

  it('matches path boundaries and trims trailing slashes like the server', () => {
    const defaults = [WORKSPACE('/work/', 'workspace-model')]
    expect(workerDefaultModelFor(defaults, 'chief', '/work')).toBe('workspace-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/work/')).toBe('workspace-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/work/app')).toBe('workspace-model')
    expect(workerDefaultModelFor(defaults, 'chief', '/workshop')).toBeUndefined()
  })

  it('resolves the engine and model parts independently', () => {
    const defaults = [WORKSPACE('/work', undefined, 'codex'), BOT('chief', 'bot-model')]
    expect(workerDefaultModelFor(defaults, 'chief', '/work')).toBe('bot-model')
  })

  it('uses the bot default when no workspace default applies', () => {
    expect(workerDefaultModelFor([BOT('chief', 'bot-model')], 'chief', '/work')).toBe('bot-model')
    expect(workerDefaultModelFor([BOT('chief', 'bot-model')], 'writer', '/work')).toBeUndefined()
    expect(workerDefaultModelFor([], 'chief', '/work')).toBeUndefined()
  })
})

describe('resolveWorkerModelDefault', () => {
  it('uses the typed folder, then the settings folder, then the home folder', () => {
    const defaults = [
      WORKSPACE('/typed', 'typed-model'),
      WORKSPACE('/settings', 'settings-model'),
      WORKSPACE('~', 'home-model'),
    ]
    expect(
      resolveWorkerModelDefault({
        defaults,
        settings: { folder: '/settings', tasks: tasks() },
        bot: 'chief',
        folder: '/typed',
      }),
    ).toEqual({ kind: 'model', model: 'typed-model' })
    expect(
      resolveWorkerModelDefault({
        defaults,
        settings: { folder: '/settings', tasks: tasks() },
        bot: 'chief',
        folder: '',
      }),
    ).toEqual({ kind: 'model', model: 'settings-model' })
    expect(
      resolveWorkerModelDefault({
        defaults,
        settings: { folder: null, tasks: tasks() },
        bot: 'chief',
        folder: '  ',
      }),
    ).toEqual({ kind: 'model', model: 'home-model' })
  })

  it('applies a default model even when the default names another engine', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('chief', 'other-engine-model', 'codex')],
        settings: { folder: null, tasks: tasks() },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'model', model: 'other-engine-model' })
  })

  it('resolves a set task tier to its configured model', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('chief', 'fast')],
        settings: { folder: null, tasks: tasks({ fast: { model: 'fast-model' } }) },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'tier', tier: 'fast', model: 'fast-model' })
  })

  it('keeps the pined account model id for a tier pinned to another account', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('chief', 'deep')],
        settings: {
          folder: null,
          tasks: tasks({ deep: { model: 'pinned-model', account: 'other-key' } }),
        },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'tier', tier: 'deep', model: 'pinned-model' })
  })

  it('reports an unset task tier', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('chief', 'standard')],
        settings: { folder: null, tasks: tasks() },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'tier-unset', tier: 'standard' })
  })

  it('reports unreadable defaults, settings, or task tiers', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: null,
        settings: { folder: null, tasks: tasks() },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'unreadable' })
    expect(
      resolveWorkerModelDefault({
        defaults: [],
        settings: null,
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'unreadable' })
    expect(
      resolveWorkerModelDefault({
        defaults: [],
        settings: { folder: null, tasks: null },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'none' })
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('chief', 'visual')],
        settings: { folder: null, tasks: null },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'tier-unreadable', tier: 'visual' })
  })

  it('reports no default when none applies', () => {
    expect(
      resolveWorkerModelDefault({
        defaults: [BOT('writer', 'writer-model')],
        settings: { folder: null, tasks: tasks() },
        bot: 'chief',
        folder: '~',
      }),
    ).toEqual({ kind: 'none' })
  })
})
