import { describe, expect, it } from 'vitest'
import {
  createDefaultTree,
  createDefaultWorkspaceLayout,
  describeLayoutNotice,
  listPaneIds,
  parseWorkspaceLayoutDocument,
  parseWorkspaceLayoutPatch,
  WORKSPACE_LAYOUT_VERSION,
} from './workspace-layout'

describe('createDefaultWorkspaceLayout', () => {
  it('starts with one chat pane and version 1', () => {
    const doc = createDefaultWorkspaceLayout()
    expect(doc.version).toBe(WORKSPACE_LAYOUT_VERSION)
    expect(doc.tree).toMatchObject({ type: 'pane', kind: 'chat', ref: null })
    expect(doc.focusedPaneId).toBe(doc.tree.type === 'pane' ? doc.tree.id : null)
    expect(doc.poppedOut).toEqual([])
    expect(doc.mainWindow).toBeNull()
  })
})

describe('parseWorkspaceLayoutDocument', () => {
  it('migrates a valid v1 document to the current version with the same tree', () => {
    const tree = {
      type: 'split' as const,
      id: 'split-1',
      direction: 'row' as const,
      children: [
        { type: 'pane' as const, id: 'chat-1', kind: 'chat' as const, ref: 'agent:main:s1' },
        { type: 'pane' as const, id: 'term-1', kind: 'terminal' as const, ref: 'term/local/a' },
      ],
      sizes: [0.4, 0.6],
    }
    const raw = {
      version: 1,
      tree,
      focusedPaneId: 'term-1',
      maximizedPaneId: null,
      mainWindow: {
        bounds: { x: 10, y: 20, width: 1200, height: 800 },
        isMaximized: false,
        displayId: 1,
      },
      poppedOut: [
        {
          id: 'pop-1',
          pane: { type: 'pane', id: 'run-1', kind: 'run', ref: 'run/local/r1' },
          bounds: { x: 100, y: 100, width: 640, height: 480 },
          displayId: null,
        },
      ],
      paneZooms: { 'browser-1': 110 },
    }
    const parsed = parseWorkspaceLayoutDocument(raw)
    expect(parsed).toEqual({ ...raw, version: WORKSPACE_LAYOUT_VERSION })
  })

  it('loads an old layout that stored the chat as a pane, with the chat fixed', () => {
    const parsed = parseWorkspaceLayoutDocument({
      version: 1,
      tree: {
        type: 'split',
        id: 'split-old',
        direction: 'row',
        children: [
          { type: 'pane', id: 'term-1', kind: 'terminal', ref: 'term/local/a' },
          { type: 'pane', id: 'chat-1', kind: 'chat', ref: 'agent:main:s1' },
        ],
        sizes: [0.55, 0.45],
      },
      focusedPaneId: 'chat-1',
      maximizedPaneId: 'chat-1',
      poppedOut: [
        {
          id: 'pop-chat',
          pane: { type: 'pane', id: 'chat-2', kind: 'chat', ref: 'agent:other:main' },
          bounds: { x: 4, y: 5, width: 320, height: 240 },
          displayId: null,
        },
      ],
    })
    expect(parsed).toMatchObject({
      version: WORKSPACE_LAYOUT_VERSION,
      focusedPaneId: 'chat-1',
      maximizedPaneId: null,
      poppedOut: [],
      tree: {
        direction: 'row',
        children: [
          { id: 'chat-1', kind: 'chat', ref: 'agent:main:s1' },
          { id: 'term-1', kind: 'terminal' },
        ],
      },
    })
    expect('error' in parsed).toBe(false)
  })

  it('rejects a corrupted tree and a newer version without throwing', () => {
    expect(parseWorkspaceLayoutDocument('{ nope')).toEqual({ error: 'not an object' })
    expect(parseWorkspaceLayoutDocument({ version: 1, tree: { type: 'pane' } })).toEqual({
      error: 'invalid tree',
    })
    expect(parseWorkspaceLayoutDocument({ version: 99, tree: createDefaultTree() })).toEqual({
      error: 'newer version 99',
      newerVersion: 99,
    })
  })

  it('clears focused/maximized ids that are not in the tree', () => {
    const parsed = parseWorkspaceLayoutDocument({
      version: 1,
      tree: createDefaultTree('chat-1'),
      focusedPaneId: 'gone',
      maximizedPaneId: 'gone',
    })
    expect(parsed).toMatchObject({
      version: WORKSPACE_LAYOUT_VERSION,
      focusedPaneId: 'chat-1',
      maximizedPaneId: null,
    })
  })

  it('rejects split sizes that do not sum to 1', () => {
    expect(
      parseWorkspaceLayoutDocument({
        version: 1,
        tree: {
          type: 'split',
          id: 's',
          direction: 'row',
          children: [
            { type: 'pane', id: 'a', kind: 'chat', ref: null },
            { type: 'pane', id: 'b', kind: 'run', ref: null },
          ],
          sizes: [0.2, 0.2],
        },
      }),
    ).toEqual({ error: 'invalid tree' })
  })
})

describe('parseWorkspaceLayoutPatch', () => {
  it('accepts a tree patch', () => {
    const tree = createDefaultTree('chat-2')
    expect(
      parseWorkspaceLayoutPatch({
        tree,
        focusedPaneId: 'chat-2',
        maximizedPaneId: null,
        poppedOut: [],
        paneZooms: {},
      }),
    ).toEqual({
      tree,
      focusedPaneId: 'chat-2',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
  })

  it('rejects a bad patch', () => {
    expect(parseWorkspaceLayoutPatch(null)).toBe('not an object')
    expect(parseWorkspaceLayoutPatch({ tree: { type: 'pane' } })).toBe('invalid tree')
  })
})

describe('describeLayoutNotice', () => {
  it('explains invalid and newer fallbacks', () => {
    expect(describeLayoutNotice({ kind: 'invalid', detail: 'not JSON' })).toContain('reset')
    expect(describeLayoutNotice({ kind: 'newer', version: 3 })).toContain('newer Classify')
  })
})

describe('tab groups in the layout document', () => {
  const chat = { type: 'pane' as const, id: 'chat-1', kind: 'chat' as const, ref: null }
  const term = {
    type: 'pane' as const,
    id: 'term-1',
    kind: 'terminal' as const,
    ref: 'term/local/a',
  }
  const web = {
    type: 'pane' as const,
    id: 'web-1',
    kind: 'browser' as const,
    ref: 'https://example.com/',
  }
  const group = { type: 'tabs' as const, id: 'tabs-1', tabs: [term, web], activeId: 'term-1' }
  const tabsTree = {
    type: 'split' as const,
    id: 'split-1',
    direction: 'row' as const,
    children: [chat, group],
    sizes: [0.5, 0.5],
  }

  it('round-trips the current document with a tab group', () => {
    const raw = {
      ...createDefaultWorkspaceLayout(tabsTree),
      focusedPaneId: 'web-1',
    }
    expect(raw.version).toBe(WORKSPACE_LAYOUT_VERSION)
    expect(parseWorkspaceLayoutDocument(JSON.parse(JSON.stringify(raw)))).toEqual(raw)
  })

  it('reads a version 2 or 3 file and renames note panes to artifact panes', () => {
    const source = () => ({
      tree: {
        type: 'tabs' as const,
        id: 'tabs-notes',
        tabs: [
          { type: 'pane' as const, id: 'notes-1', kind: 'notes' as const, ref: null },
          { type: 'pane' as const, id: 'note-1', kind: 'note' as const, ref: 'note-plan' },
          { type: 'pane' as const, id: 'note-3', kind: 'note' as const, ref: 'doc:note-plan' },
        ],
        activeId: 'note-1',
      },
      focusedPaneId: 'note-1',
      maximizedPaneId: null,
      mainWindow: null,
      poppedOut: [
        {
          id: 'pop-note',
          pane: { type: 'pane', id: 'note-2', kind: 'note', ref: 'note-other' },
          bounds: { x: 1, y: 2, width: 640, height: 480 },
          displayId: null,
        },
      ],
      paneZooms: {},
    })
    for (const version of [2, 3]) {
      const parsed = parseWorkspaceLayoutDocument({ version, ...source() })
      expect(parsed).toMatchObject({
        version: WORKSPACE_LAYOUT_VERSION,
        tree: {
          type: 'split',
          direction: 'row',
          children: [
            { type: 'pane', kind: 'chat' },
            {
              type: 'tabs',
              id: 'tabs-notes',
              tabs: [
                { type: 'pane', id: 'notes-1', kind: 'artifact', ref: 'list' },
                { type: 'pane', id: 'note-1', kind: 'artifact', ref: 'doc:note-plan' },
                { type: 'pane', id: 'note-3', kind: 'artifact', ref: 'doc:note-plan' },
              ],
              activeId: 'note-1',
            },
          ],
        },
        focusedPaneId: 'note-1',
        poppedOut: [
          {
            id: 'pop-note',
            pane: { type: 'pane', id: 'note-2', kind: 'artifact', ref: 'doc:note-other' },
          },
        ],
      })
      const again = parseWorkspaceLayoutDocument(JSON.parse(JSON.stringify(parsed)))
      expect(again).toEqual(parsed)
    }
  })

  it('reads a version 3 layout as artifact panes and keeps a web browser', () => {
    const file = `maru-artifact://${'ab'.repeat(32)}/markdown`
    const parsed = parseWorkspaceLayoutDocument({
      version: 3,
      tree: {
        type: 'tabs',
        id: 'tabs-1',
        tabs: [
          { type: 'pane', id: 'doc-1', kind: 'note', ref: 'plan' },
          { type: 'pane', id: 'home-1', kind: 'notes', ref: null },
          { type: 'pane', id: 'file-1', kind: 'browser', ref: file },
          { type: 'pane', id: 'web-1', kind: 'browser', ref: 'https://example.com/' },
        ],
        activeId: 'doc-1',
      },
      focusedPaneId: 'doc-1',
      maximizedPaneId: null,
      mainWindow: null,
      poppedOut: [
        {
          id: 'pop-file',
          pane: { type: 'pane', id: 'file-2', kind: 'browser', ref: `${file}#top` },
          bounds: { x: 1, y: 2, width: 640, height: 480 },
          displayId: null,
        },
      ],
      paneZooms: {},
    })
    expect(parsed).toMatchObject({
      version: WORKSPACE_LAYOUT_VERSION,
      tree: {
        type: 'split',
        direction: 'row',
        children: [
          { kind: 'chat' },
          {
            type: 'tabs',
            tabs: [
              { id: 'doc-1', kind: 'artifact', ref: 'doc:plan' },
              { id: 'home-1', kind: 'artifact', ref: 'list' },
              { id: 'file-1', kind: 'artifact', ref: `file:${file}` },
              { id: 'web-1', kind: 'browser', ref: 'https://example.com/' },
            ],
          },
        ],
      },
      poppedOut: [{ pane: { id: 'file-2', kind: 'artifact', ref: `file:${file}#top` } }],
    })
    const again = parseWorkspaceLayoutDocument(JSON.parse(JSON.stringify(parsed)))
    expect(again).toEqual(parsed)
  })

  it('rewrites a version 4 browser pane that still holds a file address', () => {
    const file = `maru-artifact://${'cd'.repeat(32)}/`
    const parsed = parseWorkspaceLayoutDocument({
      version: 4,
      tree: { type: 'pane', id: 'file-1', kind: 'browser', ref: file },
      focusedPaneId: 'file-1',
      maximizedPaneId: null,
      mainWindow: null,
      poppedOut: [],
      paneZooms: {},
    })
    expect(parsed).toMatchObject({
      version: 6,
      tree: {
        type: 'split',
        direction: 'row',
        children: [
          { kind: 'chat' },
          { type: 'pane', id: 'file-1', kind: 'artifact', ref: `file:${file}` },
        ],
      },
    })
  })

  it('rewrites an old pane kind in a patch so it is not stored again', () => {
    const patch = parseWorkspaceLayoutPatch({
      tree: { type: 'pane', id: 'note-1', kind: 'note', ref: 'note-plan' },
      focusedPaneId: 'note-1',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    expect(patch).toMatchObject({
      tree: {
        type: 'split',
        direction: 'row',
        children: [
          { kind: 'chat' },
          { type: 'pane', id: 'note-1', kind: 'artifact', ref: 'doc:note-plan' },
        ],
      },
      focusedPaneId: 'note-1',
    })
  })

  it('lists every tab as a pane id', () => {
    expect(listPaneIds(tabsTree)).toEqual(['chat-1', 'term-1', 'web-1'])
  })

  it('rejects broken tab groups', () => {
    const broken = (tabs: unknown) =>
      parseWorkspaceLayoutDocument({
        version: 2,
        tree: { ...tabsTree, children: [chat, tabs] },
      })
    expect(broken({ ...group, tabs: [] })).toEqual({ error: 'invalid tree' })
    expect(broken({ ...group, activeId: 'gone' })).toEqual({ error: 'invalid tree' })
    expect(broken({ ...group, tabs: [term, tabsTree] })).toEqual({ error: 'invalid tree' })
    expect(broken({ ...group, tabs: [term, { ...web, id: 'chat-1' }] })).toEqual({
      error: 'invalid tree',
    })
  })

  it('does not accept tab groups in a v1 document', () => {
    expect(parseWorkspaceLayoutDocument({ version: 1, tree: tabsTree })).toEqual({
      error: 'invalid tree',
    })
  })

  it('accepts a tab group in a renderer patch', () => {
    const patch = parseWorkspaceLayoutPatch({
      tree: tabsTree,
      focusedPaneId: 'web-1',
      maximizedPaneId: null,
      poppedOut: [],
      paneZooms: {},
    })
    expect(patch).toMatchObject({ tree: tabsTree, focusedPaneId: 'web-1' })
  })
})
