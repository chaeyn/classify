// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex } from '../../shared/assistant'
import { SERVER_TEAM, seatSessionKey } from '../../shared/teams'
import { resetWorkspaceState } from '../workspace/workspaceStore'
import { AssistantApp } from './AssistantPanel'
import { resetBotTeamsCache } from './teams'

const gate = vi.hoisted(() => {
  let open = () => undefined as void
  const ready = new Promise<void>((resolve) => {
    open = () => resolve()
  })
  return { ready, open: () => open() }
})

vi.mock('./TeamInfoRail', async (original) => {
  await gate.ready
  return original()
})

beforeEach(() => {
  resetWorkspaceState()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 900px'),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  cleanup()
  resetWorkspaceState()
  resetBotTeamsCache()
  vi.unstubAllGlobals()
})

const bot = (id: string, name: string, isDefault: boolean) => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle' as const,
  unread: 0,
  activity: null,
})

const session = (key: string, agentId: string, title: string, updatedAt: number) => ({
  key,
  agentId,
  title,
  preview: '',
  updatedAt,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
})

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [bot('chief', 'Chief', true), bot('research', 'Research', false)],
  sessions: [
    session('agent:chief:main', 'chief', 'Weekly plan', 2),
    session('agent:chief:group-research-desk', 'chief', 'Research desk', 1),
  ],
  routines: [],
  serverTeams: [
    {
      id: 'research-desk',
      name: 'Research desk',
      coordinatorId: 'chief',
      memberIds: ['chief', 'research'],
      sessionKey: 'agent:chief:group-research-desk',
      createdAt: 1,
      updatedAt: 1,
      backend: SERVER_TEAM,
      seatKeys: { research: seatSessionKey('research', 'research-desk') },
    },
  ],
}

const api = {
  snapshot: async () => ({ index, runs: [], subagents: [] }),
  openSession: async () => [],
  readSession: async () => [],
  controls: () => new Promise<never>(() => undefined),
  listReactions: async () => ({}),
  subscribe: () => () => undefined,
} as unknown as AssistantApi

it('keeps the rail column while the first team rail loads', async () => {
  const { container } = render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
    />,
  )
  const toolbar = await screen.findByRole('banner', { name: 'Toolbar' })
  fireEvent.click(await within(toolbar).findByRole('button', { name: 'Chief' }))
  await screen.findByRole('complementary', { name: 'Chief' })

  fireEvent.click(await screen.findByRole('button', { name: /^Research desk, / }))
  await within(toolbar).findByRole('button', { name: 'Research desk, team' })
  expect(screen.queryByRole('complementary', { name: 'Research desk' })).toBeNull()
  expect(container.querySelectorAll('.right-rail.bot-info-rail')).toHaveLength(1)

  await act(async () => gate.open())
  expect(await screen.findByRole('complementary', { name: 'Research desk' })).toBeTruthy()
  expect(container.querySelectorAll('.right-rail.bot-info-rail')).toHaveLength(1)
})
