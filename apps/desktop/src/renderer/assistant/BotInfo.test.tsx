// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Routine } from '../../shared/assistant'
import type { BotModelsView } from '../../shared/bot-models'
import type { HandoffApi } from '../../shared/handoff'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { emptyTaskModels } from '../../shared/task-models'
import type { MemoryTypeList } from '../../shared/memory'
import type { MemoryType } from '../../shared/memory-layout'
import { botAppearanceStore } from './botAppearance'
import { BotInfo, BotInfoRail } from './BotInfo'
import { createFakeServerSettings } from './fakeServerSettings'
import { setHandoffApi } from './handoffClient'
import { loadPinnedBots, resetPinnedBotsCache } from './pinnedBots'
import { UiProvider } from './ui'

const dispatch = vi.fn()
let serverSettings: ServerSettingsApi | null = null
const handoffApi: HandoffApi = {
  answer: async () => ({ ok: false, code: 'failed', error: 'unused' }),
  undo: async () => ({ ok: false, code: 'failed', error: 'unused' }),
  hold: async () => ({ ok: false, code: 'failed', error: 'unused' }),
  setCountdown: async (_bot, on) => ({ ok: true, value: on }),
  setMode: async (_bot, mode) => ({ ok: true, value: mode }),
}
const botModels = vi.fn(async (): Promise<{ ok: true; view: BotModelsView }> => ({
  ok: true,
  view: {
    botId: 'test-bot',
    botName: 'Test Bot',
    chain: [{ model: 'claude-opus' }],
    tier: null,
    effort: null,
    effective: { model: { model: 'claude-opus' }, effort: null },
    models: [
      {
        ref: '@auto/claude-opus',
        name: 'Claude Opus',
        short: 'Claude Opus',
        group: 'Claude',
        provider: 'claude',
        account: 'Claude Pro',
        unavailable: null,
        thinkingLevels: [],
        thinkingDefault: null,
      },
    ],
    accountModels: [],
    modelsError: null,
    modelsNotice: null,
    tasks: emptyTaskModels(),
    conversations: [],
    bots: [
      {
        id: 'test-bot',
        name: 'Test Bot',
        tier: null,
        primary: '@auto/claude-opus',
        effort: null,
      },
    ],
  },
}))

function list(type: MemoryType, names: string[]): MemoryTypeList {
  return {
    agentId: 'test-bot',
    type,
    gap: null,
    totalBytes: 0,
    items: names.map((name) => ({
      name,
      type,
      size: 1,
      updatedAtMs: 1,
      missing: false,
      hash: 'h',
    })),
  }
}

const memory = {
  listByType: vi.fn(async (_agentId: string, type: MemoryType) =>
    type === 'work'
      ? list(type, ['work/launch/brief.md', 'work/launch/decisions.md'])
      : list(type, []),
  ),
}

function routine(id: string, agentId: string, name: string): Routine {
  return {
    id,
    name,
    agentId,
    enabled: true,
    schedule: 'Weekdays at 8:15 AM',
    cronExpr: null,
    tz: null,
    nextRunAt: null,
    lastStatus: null,
    sessionKey: null,
  }
}

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  return {
    ...actual,
    useAssistant: () => ({ store: { dispatch, botModels }, memory, serverSettings }),
    useAssistantState: () => ({
      runs: {},
      optimistic: null,
      index: {
        server: { kind: 'connected' },
        agents: [],
        sessions: [],
        routines: [
          routine('r1', 'test-bot', 'Morning digest'),
          routine('r2', 'other-bot', 'Other routine'),
        ],
      },
    }),
    useNow: () => 0,
    usePortalContainer: () => document.body,
  }
})

const agent: Agent = {
  id: 'test-bot',
  name: 'Test Bot',
  emoji: null,
  title: 'Research helper',
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity: null,
}

function renderInfo() {
  const onClose = vi.fn()
  const onOpenSettings = vi.fn()
  render(
    <UiProvider container={document.body}>
      <BotInfo agent={agent} onClose={onClose} onOpenSettings={onOpenSettings} />
    </UiProvider>,
  )
  return { onClose, onOpenSettings }
}

afterEach(async () => {
  cleanup()
  dispatch.mockReset()
  botModels.mockClear()
  localStorage.clear()
  serverSettings = null
  setHandoffApi(null)
  resetPinnedBotsCache()
  await botAppearanceStore.set('test-bot', null)
})

describe('BotInfo', () => {
  it('shows identity and only this bot’s routines', () => {
    renderInfo()
    expect(screen.getByText('Test Bot')).toBeTruthy()
    expect(screen.getByText('Research helper')).toBeTruthy()
    const routines = screen.getByRole('region', { name: 'Routines' })
    expect(within(routines).getByText('Morning digest')).toBeTruthy()
    expect(within(routines).queryByText('Other routine')).toBeNull()
    expect(within(routines).getByRole('button', { name: 'Delete Morning digest' })).toBeTruthy()
  })

  it('keeps the routine actions and switch together in the routines section', () => {
    renderInfo()
    const routines = screen.getByRole('region', { name: 'Routines' })
    for (const name of ['Edit Morning digest', 'Run Morning digest now', 'Delete Morning digest']) {
      const button = within(routines).getByRole('button', { name })
      expect(button.className).toContain('routine-row-action')
    }
    expect(within(routines).getByRole('switch', { name: 'Morning digest enabled' })).toBeTruthy()
  })

  it('puts the edit button beside the bot name and updates the name after saving', async () => {
    renderInfo()
    const name = screen.getByText('Test Bot')
    const edit = screen.getByRole('button', { name: 'Edit bot' })
    expect(name.parentElement?.contains(edit)).toBe(true)

    fireEvent.click(edit)
    expect(screen.getByRole('heading', { name: 'Edit bot' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Display name' }), {
      target: { value: 'Brief desk' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByText('Brief desk')).toBeTruthy())
    expect(screen.queryByRole('heading', { name: 'Edit bot' })).toBeNull()
  })

  it('lists the bot’s work files by folder', async () => {
    renderInfo()
    const files = screen.getByRole('region', { name: 'Work files' })
    expect(await within(files).findByText('work/launch/brief.md')).toBeTruthy()
    expect(within(files).getByText('work/launch/decisions.md')).toBeTruthy()
    expect(within(files).getAllByText('Empty')).toHaveLength(2)
  })

  it('pins the bot from the switch', () => {
    renderInfo()
    fireEvent.click(screen.getByRole('switch', { name: 'Pinned in the roster' }))
    expect(loadPinnedBots()).toContain('test-bot')
  })

  it('opens this bot’s memory in Settings', () => {
    const { onClose, onOpenSettings } = renderInfo()
    fireEvent.click(screen.getByRole('button', { name: 'Open memory' }))
    expect(onOpenSettings).toHaveBeenCalledWith('memory', agent.id)
    expect(onClose).toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('does not show Computer or Voice chat sections in the rail', () => {
    render(
      <UiProvider container={document.body}>
        <BotInfoRail agent={agent} onClose={vi.fn()} onOpenMemory={vi.fn()} />
      </UiProvider>,
    )
    expect(screen.getByRole('region', { name: 'Routines' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Computer' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Voice chat' })).toBeNull()
    expect(screen.queryByText('Bot’s computer')).toBeNull()
    expect(screen.queryByText('No active session')).toBeNull()
    expect(screen.queryByText('Voice chat is coming soon.')).toBeNull()
  })

  it('sends shared skills and tools to account settings', () => {
    const { onOpenSettings } = renderInfo()
    const shared = screen.getByRole('region', { name: 'Skills and tools' })
    expect(within(shared).getByText('Shared across all bots on this account.')).toBeTruthy()
    fireEvent.click(within(shared).getByRole('button', { name: 'Open account settings' }))
    expect(onOpenSettings).toHaveBeenCalledWith('account')
  })

  it('shows the shared hand-off countdown before server settings load', () => {
    setHandoffApi(handoffApi)
    render(
      <UiProvider container={document.body}>
        <BotInfoRail agent={agent} onClose={vi.fn()} onOpenMemory={vi.fn()} />
      </UiProvider>,
    )
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'SOUL' }))
    expect(screen.getByText('Hand over automatically after 100 s')).toBeTruthy()
  })

  it('shows the hand-off countdown saved on the server', async () => {
    const settings = createFakeServerSettings()
    await settings.update({ handoffSeconds: 300 })
    serverSettings = settings
    setHandoffApi(handoffApi)
    render(
      <UiProvider container={document.body}>
        <BotInfoRail agent={agent} onClose={vi.fn()} onOpenMemory={vi.fn()} />
      </UiProvider>,
    )
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'SOUL' }))
    expect(await screen.findByText('Hand over automatically after 300 s')).toBeTruthy()
  })

  it('shows the model card in the rail Model tab and in the BotInfo dialog', async () => {
    renderInfo()
    const dialogCard = await screen.findByRole('group', { name: 'Model' })
    expect(
      within(dialogCard).getByRole('button', { name: 'Model and effort: Claude Opus Default' }),
    ).toBeTruthy()
    expect(
      within(dialogCard).getByText('Direct chain', { selector: '.bot-model-source-line' }),
    ).toBeTruthy()
    cleanup()

    render(
      <UiProvider container={document.body}>
        <BotInfoRail agent={agent} onClose={vi.fn()} onOpenMemory={vi.fn()} />
      </UiProvider>,
    )
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Model' }))
    const railCard = await screen.findByRole('group', { name: 'Model' })
    expect(
      within(railCard).getByRole('button', { name: 'Model and effort: Claude Opus Default' }),
    ).toBeTruthy()
  })
})
