import { beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_LOCATION, sessionKey, type RunId } from '../../shared/runs'
import { findPane, findTabGroup, isPane, isSplit, listPanes, listTabGroups } from './splitTree'
import {
  fillNewPaneAsBrowser,
  focusPane,
  getWorkspaceState,
  openNewTab,
  openSessionInPane,
  openSubagentTab,
  openWorkerTab,
  openWorkersTab,
  resetWorkspaceState,
  resizeWorkspaceSplit,
} from './workspaceStore'
import { parseWorkerPaneRef, workerPaneRef } from './workerPaneRef'

const term = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'a' as RunId })

beforeEach(() => {
  resetWorkspaceState()
})

function sideShare(): number {
  const tree = getWorkspaceState().tree
  if (!isSplit(tree)) throw new Error('expected a split')
  const chat = tree.children.findIndex((child) => isPane(child) && child.kind === 'chat')
  if (chat < 0) throw new Error('expected a chat child')
  const side = tree.sizes[chat === 0 ? 1 : 0]
  if (side === undefined) throw new Error('expected a side child')
  return side
}

describe('worker tabs', () => {
  it('opens a Worker as a tab in the open side group instead of a third column', () => {
    openSessionInPane(term)
    const worker = openWorkerTab({
      agentId: 'chief',
      sessionKey: 'agent:chief:main',
      workerId: 'worker-1',
    })
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    expect(listTabGroups(state.tree)).toHaveLength(1)
    expect(findTabGroup(state.tree, worker)?.tabs.map((tab) => tab.id)).toContain(worker)
    expect(listPanes(state.tree)).toHaveLength(3)
    expect(state.focusedPaneId).toBe(worker)
    expect(findPane(state.tree, worker)).toMatchObject({
      kind: 'worker',
      ref: workerPaneRef({
        agentId: 'chief',
        sessionKey: 'agent:chief:main',
        teamId: null,
        workerId: 'worker-1',
      }),
    })
  })

  it('reopening the same Worker focuses its tab', () => {
    openSessionInPane(term)
    const first = openWorkerTab({ agentId: 'chief', sessionKey: 'agent:chief:main', workerId: 'w' })
    const chat = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'chat')
    if (!chat) throw new Error('expected chat')
    focusPane(chat.id)
    const again = openWorkerTab({ agentId: 'chief', sessionKey: 'agent:chief:main', workerId: 'w' })
    expect(again).toBe(first)
    expect(getWorkspaceState().focusedPaneId).toBe(first)
    expect(findTabGroup(getWorkspaceState().tree, first)?.tabs).toHaveLength(2)
  })

  it('keeps the Workers list and each Worker detail as separate tabs', () => {
    const list = openWorkersTab({ agentId: 'chief', sessionKey: 'agent:chief:main' })
    const one = openWorkerTab({ agentId: 'chief', sessionKey: 'agent:chief:main', workerId: 'one' })
    const two = openWorkerTab({ agentId: 'chief', sessionKey: 'agent:chief:main', workerId: 'two' })
    const group = findTabGroup(getWorkspaceState().tree, list)
    expect(group?.tabs.map((tab) => tab.id)).toEqual([list, one, two])
    expect(list).not.toBe(one)
    expect(one).not.toBe(two)
  })

  it('opens a subagent follow-up as its own tab and reuses it', () => {
    const first = openSubagentTab('agent:chief:sub-1')
    const second = openSubagentTab('agent:chief:sub-1')
    expect(second).toBe(first)
    expect(parseWorkerPaneRef(findPane(getWorkspaceState().tree, first)?.ref ?? null)).toBeNull()
    expect(findPane(getWorkspaceState().tree, first)).toMatchObject({
      kind: 'subagent',
      ref: 'subagent:agent:chief:sub-1',
    })
  })
})

describe('an empty new tab', () => {
  it('starts narrow and widens when content opens', () => {
    const picker = openNewTab() ?? ''
    expect(sideShare()).toBeCloseTo(0.28)
    fillNewPaneAsBrowser(picker)
    expect(sideShare()).toBeCloseTo(0.42)
  })

  it('opens a Worker tab at the content width, not the empty-tab width', () => {
    openWorkerTab({ agentId: 'chief', sessionKey: null, workerId: 'w' })
    expect(sideShare()).toBeCloseTo(0.42)
  })

  it('leaves a width the person dragged alone when the picker fills', () => {
    const picker = openNewTab() ?? ''
    const chat = listPanes(getWorkspaceState().tree).find((pane) => pane.kind === 'chat')
    if (!chat) throw new Error('expected chat')
    const state = getWorkspaceState()
    if (!isSplit(state.tree)) throw new Error('expected split')
    const chatIndex = state.tree.children.findIndex(
      (child) => isPane(child) && child.id === chat.id,
    )
    const sizes = [...state.tree.sizes]
    sizes[chatIndex === 0 ? 1 : 0] = 0.35
    sizes[chatIndex === 0 ? 0 : 1] = 0.65
    // Resize through the public path so the tree is replaced the way a drag replaces it.
    resizeWorkspaceSplit(state.tree.id, sizes)
    fillNewPaneAsBrowser(picker)
    expect(sideShare()).toBeCloseTo(0.35)
  })
})

describe('a plain split', () => {
  it('still opens a Worker as a split column when the chat has no tab group yet', () => {
    const worker = openWorkerTab({ agentId: 'chief', sessionKey: null, workerId: 'w' })
    const state = getWorkspaceState()
    expect(isSplit(state.tree)).toBe(true)
    expect(findTabGroup(state.tree, worker)?.tabs).toHaveLength(1)
    expect(listPanes(state.tree)).toHaveLength(2)
  })
})
