import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultTree, createDefaultWorkspaceLayout } from '../../shared/workspace-layout'
import { createWorkspaceLayoutStore } from './store'

let dir: string
const logs: string[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'classify-workspace-layout-'))
  logs.length = 0
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('workspace layout store', () => {
  it('starts with the default layout when the file is missing', async () => {
    const file = join(dir, 'workspace-layout.json')
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const loaded = await store.load()
    expect(loaded.document.tree).toMatchObject({ type: 'pane', kind: 'chat' })
    expect(loaded.notice).toBeNull()
  })

  it('round-trips a patch atomically with mode 0600', async () => {
    const file = join(dir, 'workspace-layout.json')
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const tree = {
      type: 'split' as const,
      id: 'split-1',
      direction: 'row' as const,
      children: [
        { type: 'pane' as const, id: 'chat-1', kind: 'chat' as const, ref: 'agent:main:s1' },
        { type: 'pane' as const, id: 'term-1', kind: 'terminal' as const, ref: 'term/local/a' },
      ],
      sizes: [0.5, 0.5],
    }
    const saved = await store.applyPatch({
      tree,
      focusedPaneId: 'term-1',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    expect(saved.tree).toEqual(tree)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    const onDisk = JSON.parse(await readFile(file, 'utf8'))
    expect(onDisk.tree).toEqual(tree)
    expect(onDisk.focusedPaneId).toBe('term-1')

    const again = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    expect((await again.load()).document.focusedPaneId).toBe('term-1')
  })

  it('keeps main window bounds across tree patches', async () => {
    const file = join(dir, 'workspace-layout.json')
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    await store.setMainWindow({
      bounds: { x: 40, y: 60, width: 1100, height: 700 },
      isMaximized: false,
      displayId: 2,
    })
    await store.applyPatch({
      tree: createDefaultTree('chat-9'),
      focusedPaneId: 'chat-9',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    const loaded = await store.load()
    expect(loaded.document.mainWindow).toEqual({
      bounds: { x: 40, y: 60, width: 1100, height: 700 },
      isMaximized: false,
      displayId: 2,
    })
  })

  it('keeps main-owned popped-out windows across tree patches', async () => {
    const file = join(dir, 'workspace-layout.json')
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const entry = {
      id: 'popout-term-1',
      pane: { type: 'pane' as const, id: 'term-1', kind: 'terminal' as const, ref: 'term/local/a' },
      bounds: { x: 100, y: 80, width: 480, height: 320 },
      displayId: 1,
    }
    await store.upsertPoppedOut(entry)
    await store.applyPatch({
      tree: createDefaultTree('chat-9'),
      focusedPaneId: 'chat-9',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    expect((await store.load()).document.poppedOut).toEqual([entry])
    await store.updatePoppedOutBounds(
      'popout-term-1',
      { x: 120, y: 90, width: 500, height: 340 },
      2,
    )
    expect((await store.load()).document.poppedOut[0]?.bounds).toEqual({
      x: 120,
      y: 90,
      width: 500,
      height: 340,
    })
    await store.removePoppedOut('popout-term-1')
    expect((await store.load()).document.poppedOut).toEqual([])
  })

  it('quarantines a corrupt file and falls back to the default', async () => {
    const file = join(dir, 'workspace-layout.json')
    await writeFile(file, '{ nope')
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const loaded = await store.load()
    expect(loaded.document).toEqual(createDefaultWorkspaceLayout())
    expect(loaded.notice).toEqual({ kind: 'invalid', detail: 'not JSON' })
    expect(await readFile(join(dir, 'workspace-layout.invalid.json'), 'utf8')).toBe('{ nope')
    expect(logs.some((line) => line.includes('not JSON'))).toBe(true)
  })

  it('quarantines a newer version without overwriting it in place', async () => {
    const file = join(dir, 'workspace-layout.json')
    const newer = {
      version: 9,
      tree: createDefaultTree('future'),
      extra: 'keep-me',
    }
    await writeFile(file, `${JSON.stringify(newer)}\n`)
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const loaded = await store.load()
    expect(loaded.notice).toEqual({ kind: 'newer', version: 9 })
    expect(loaded.document.version).toBe(6)
    const bak = JSON.parse(await readFile(join(dir, 'workspace-layout.v9.bak.json'), 'utf8'))
    expect(bak).toEqual(newer)
  })

  it('quarantines an invalid tree shape', async () => {
    const file = join(dir, 'workspace-layout.json')
    await writeFile(file, `${JSON.stringify({ version: 1, tree: { type: 'pane' } })}\n`)
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const loaded = await store.load()
    expect(loaded.notice?.kind).toBe('invalid')
    expect(await readFile(join(dir, 'workspace-layout.invalid.json'), 'utf8')).toContain(
      '"version":1',
    )
  })

  it('loads a v1 file as the current version and saves tab groups at that version', async () => {
    const file = join(dir, 'workspace-layout.json')
    const v1 = {
      version: 1,
      tree: {
        type: 'split',
        id: 'split-1',
        direction: 'row',
        children: [
          { type: 'pane', id: 'chat-1', kind: 'chat', ref: 'agent:main:s1' },
          { type: 'pane', id: 'term-1', kind: 'terminal', ref: 'term/local/a' },
        ],
        sizes: [0.5, 0.5],
      },
      focusedPaneId: 'term-1',
      maximizedPaneId: null,
      mainWindow: null,
      poppedOut: [
        {
          id: 'popout-run-1',
          pane: { type: 'pane', id: 'run-1', kind: 'run', ref: 'run/local/r1' },
          bounds: { x: 10, y: 10, width: 400, height: 300 },
          displayId: null,
        },
      ],
      paneZooms: {},
    }
    await writeFile(file, `${JSON.stringify(v1)}\n`)
    const store = createWorkspaceLayoutStore(file, (message) => logs.push(message))
    const loaded = await store.load()
    expect(loaded.notice).toBeNull()
    expect(loaded.document).toEqual({ ...v1, version: 6 })

    const tabsTree = {
      type: 'split' as const,
      id: 'split-1',
      direction: 'row' as const,
      children: [
        { type: 'pane' as const, id: 'chat-1', kind: 'chat' as const, ref: 'agent:main:s1' },
        {
          type: 'tabs' as const,
          id: 'tabs-1',
          tabs: [
            { type: 'pane' as const, id: 'term-1', kind: 'terminal' as const, ref: 'term/local/a' },
            {
              type: 'pane' as const,
              id: 'web-1',
              kind: 'browser' as const,
              ref: 'https://example.com/',
            },
          ],
          activeId: 'web-1',
        },
      ],
      sizes: [0.5, 0.5],
    }
    await store.applyPatch({
      tree: tabsTree,
      focusedPaneId: 'web-1',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    const onDisk = JSON.parse(await readFile(file, 'utf8'))
    expect(onDisk.version).toBe(6)
    expect(onDisk.tree).toEqual(tabsTree)
    expect(onDisk.poppedOut).toEqual(v1.poppedOut)

    const reopened = await createWorkspaceLayoutStore(file).load()
    expect(reopened.notice).toBeNull()
    expect(reopened.document.tree).toEqual(tabsTree)
    expect(reopened.document.focusedPaneId).toBe('web-1')
  })
})
