// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ControlsView } from '../../shared/session-settings'
import { SERVER_TEAM, seatSessionKey, teamSessionKey, type ServerTeam } from '../../shared/teams'
import type { BotConnection } from './connection'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { TeamInfoRail } from './TeamInfoRail'
import { followServerTeams, resetBotTeamsCache } from './teams'
import { UiProvider } from './ui'

const LIVE: BotConnection = {
  connected: true,
  status: { kind: 'connected' },
}

const LEVELS = ['low', 'medium', 'high', 'xhigh'].map((id) => ({ id, label: id }))

const VIEW: ControlsView = {
  models: [
    {
      ref: 'acme/a',
      name: 'Model A',
      unavailable: null,
      thinkingLevels: LEVELS,
      thinkingDefault: null,
    },
    {
      ref: 'acme/b',
      name: 'Model B',
      unavailable: null,
      thinkingLevels: LEVELS,
      thinkingDefault: null,
    },
  ],
  settings: { model: null, thinkingLevel: 'high', permissionMode: 'guarded' },
  defaults: {
    model: 'acme/a',
    thinkingLevel: 'medium',
    thinkingLevels: LEVELS,
    permissionMode: 'full',
  },
}

const team: ServerTeam = {
  id: 'desk',
  name: 'Research desk',
  coordinatorId: 'lead',
  memberIds: ['lead', 'scout'],
  sessionKey: teamSessionKey('lead', 'desk'),
  createdAt: 1,
  updatedAt: 1,
  backend: SERVER_TEAM,
  seatKeys: { scout: seatSessionKey('scout', 'desk') },
}

const agent = (id: string, name: string): Agent => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
})

const agents = [agent('lead', 'Lead'), agent('scout', 'Scout'), agent('writer', 'Writer')]

function setup(group: ServerTeam = team, view: ControlsView = VIEW) {
  const stub = {
    controls: vi.fn(async () => view),
    patchSession: vi.fn(async (_sessionKey: string, patch: Record<string, unknown>) => ({
      ok: true as const,
      view: { ...view, settings: { ...view.settings, ...patch } },
    })),
    updateTeam: vi.fn(async () => ({ ok: true as const })),
    deleteTeam: vi.fn(async () => ({ ok: true as const })),
  }
  const store = createAssistantStore(stub as unknown as AssistantApi)
  followServerTeams([group])
  const onClose = vi.fn()
  const onDeleted = vi.fn()
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <TeamInfoRail
          group={group}
          agents={agents}
          link={LIVE}
          onClose={onClose}
          onDeleted={onDeleted}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { stub, onClose, onDeleted }
}

async function pickModel(groupName: string, item: string) {
  const group = screen.getByRole('group', { name: groupName })
  const button = await within(group).findByRole('button', { name: /^Model and effort:/ })
  fireEvent.keyDown(button, { key: 'Enter' })
  await act(async () => undefined)
  fireEvent.click(screen.getByRole('menuitemradio', { name: item }))
  await act(async () => undefined)
}

afterEach(() => {
  cleanup()
  resetBotTeamsCache()
  window.localStorage.clear()
})

describe('TeamInfoRail', () => {
  it('shows the team settings and lets the leader and a member pick their own models', async () => {
    const { stub, onClose } = setup()
    expect(screen.getByRole('heading', { name: 'Research desk' })).toBeTruthy()
    expect(screen.getByText('2 bots')).toBeTruthy()
    await act(async () => undefined)

    await pickModel('Model for Lead', 'Model B')
    expect(stub.patchSession).toHaveBeenNthCalledWith(1, team.sessionKey, { model: 'acme/b' })

    await pickModel('Model for Scout', 'Model B')
    expect(stub.patchSession).toHaveBeenNthCalledWith(2, seatSessionKey('scout', 'desk'), {
      model: 'acme/b',
    })
    expect(stub.patchSession.mock.calls.some(([key]) => String(key).endsWith(':main'))).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Close team settings' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows the current Claude model in each saved member picker', async () => {
    const claudeView: ControlsView = {
      ...VIEW,
      models: [
        {
          ref: '@auto/claude-opus-5-5',
          name: 'Claude Opus 5.5',
          group: 'Claude',
          provider: 'claude',
          account: 'Claude',
          short: 'Claude Opus 5.5',
          unavailable: null,
          thinkingLevels: LEVELS,
          thinkingDefault: null,
        },
        ...VIEW.models,
      ],
    }
    setup(team, claudeView)
    await act(async () => undefined)
    for (const name of ['Model for Lead', 'Model for Scout']) {
      const picker = screen.getByRole('group', { name })
      const button = await within(picker).findByRole('button', { name: /^Model and effort:/ })
      fireEvent.keyDown(button, { key: 'Enter' })
      await act(async () => undefined)
      expect(screen.getByRole('menuitemradio', { name: 'Claude Opus 5.5, Claude' })).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await act(async () => undefined)
    }
  })

  it('says a member model is set on Maru Server when there is no seat', async () => {
    const { seatKeys: _seatKeys, ...older } = team
    setup(older)
    await act(async () => undefined)
    const member = screen.getByRole('group', { name: 'Model for Scout' })
    expect(within(member).getByText("You can set this member's model on Maru Server.")).toBeTruthy()
  })

  it('renames the team, changes its members, and saves with updateTeam', async () => {
    const { stub } = setup()
    await act(async () => undefined)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Front desk' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Writer/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(stub.updateTeam).toHaveBeenCalledWith({
        id: 'desk',
        name: 'Front desk',
        coordinatorId: 'lead',
        memberIds: ['lead', 'scout', 'writer'],
      }),
    )
  })

  it('confirms deletion in the team dialog and calls deleteTeam', async () => {
    const { stub, onDeleted } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete Research desk?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }))
    await waitFor(() => expect(stub.deleteTeam).toHaveBeenCalledWith('desk'))
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })
})
