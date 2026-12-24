// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { TitleBar } from './TitleBar'
import { UiProvider } from './ui'

const dispatch = vi.fn()
const patchSession = vi.fn(async (_sessionKey: string, _patch: unknown) => ({
  ok: true as const,
  view: {} as never,
}))
let currentView: unknown = null
let currentAgent: { id: string; name: string } | null = null
let currentSessions: unknown[] = []
const mainSession = {
  key: 'agent:chief:main',
  agentId: 'chief',
  title: 'Chief',
  preview: '',
  updatedAt: 0,
  unread: false,
  unreadCount: 0,
  readThrough: null,
  running: false,
  briefing: false,
}
const mainView = {
  kind: 'agent',
  agentId: 'chief',
  session: { kind: 'existing', key: 'agent:chief:main' },
}

vi.mock('./context', async () => {
  const actual = await vi.importActual<typeof import('./context')>('./context')
  return {
    ...actual,
    useAssistant: () => ({
      store: { dispatch, getState: () => ({}), patchSession },
      platform: 'darwin',
    }),
    useAssistantState: () => ({
      view: currentView,
      runs: {},
      rail: { open: true, tab: 'workers' },
      index: { agents: [], sessions: currentSessions, server: { kind: 'connected' } },
    }),
    useSteadyAssistantState: () => ({
      view: currentView,
      runs: {},
      rail: { open: true, tab: 'workers' },
      index: { agents: [], sessions: currentSessions, server: { kind: 'connected' } },
    }),
    useAssistantSelector: (select: (state: unknown) => unknown) =>
      select({
        view: currentView,
        runs: {},
        rail: { open: true, tab: 'workers' },
        index: { agents: [], sessions: currentSessions, server: { kind: 'connected' } },
      }),
    useNow: () => 0,
    usePortalContainer: () => document.body,
    shortcutLabel: () => '⌘K',
  }
})

vi.mock('./store', () => ({
  selectCurrentAgent: () => currentAgent,
  selectTranscript: () => null,
}))

vi.mock('./botAppearance', () => ({
  useResolvedAppearance: () => ({ displayName: 'Bot', avatarId: 'ball', colorSlot: 0 }),
}))

describe('TitleBar sidebar toggle', () => {
  afterEach(() => {
    cleanup()
    dispatch.mockReset()
    patchSession.mockReset()
    currentView = null
    currentAgent = null
    currentSessions = []
    Reflect.deleteProperty(window, 'classify')
    window.localStorage.clear()
    resetBotTeamsCache()
  })

  it('calls onToggleCollapsed when the sidebar control is activated', () => {
    const onToggleCollapsed = vi.fn()
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed
          onToggleCollapsed={onToggleCollapsed}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const toggle = screen.getByRole('button', { name: 'Expand sidebar' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('assistant-sidebar')
    fireEvent.click(toggle)
    expect(onToggleCollapsed).toHaveBeenCalledTimes(1)
  })

  it('keeps the New bot plus button available in both sidebar layouts', () => {
    const onNewBot = vi.fn()
    const view = (collapsed: boolean) => (
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={collapsed}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={onNewBot}
        />
      </UiProvider>
    )
    const { rerender } = render(view(false))
    const button = screen.getByRole('button', { name: 'New bot' })
    expect(button.querySelector('svg.lucide-plus')).toBeTruthy()
    fireEvent.click(button)
    expect(onNewBot).toHaveBeenCalledTimes(1)

    rerender(view(true))
    const collapsedButton = screen.getByRole('button', { name: 'New bot' })
    expect(collapsedButton).toBe(button)
    fireEvent.click(collapsedButton)
    expect(onNewBot).toHaveBeenCalledTimes(2)
  })

  it('renders no Share entry and no Actions menu', () => {
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /share/i })).toBeNull()
    expect(screen.queryByText(/share/i)).toBeNull()
  })

  it('opens Export from the conversation menu', async () => {
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const menu = screen.getByRole('button', { name: 'Conversation menu' })
    await act(async () => {
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    expect(await screen.findByRole('menuitem', { name: 'Export' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Library' })).toBeTruthy()
  })

  it('turns off reply suggestions for this conversation from the conversation menu', async () => {
    currentView = mainView
    currentSessions = [mainSession]
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const menu = screen.getByRole('button', { name: 'Conversation menu' })
    await act(async () => {
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Turn off reply suggestions here' }),
    )
    await waitFor(() =>
      expect(patchSession).toHaveBeenCalledWith('agent:chief:main', { replySuggest: false }),
    )
  })

  it('turns reply suggestions back on for this conversation from the conversation menu', async () => {
    currentView = mainView
    currentSessions = [{ ...mainSession, replySuggest: false }]
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const menu = screen.getByRole('button', { name: 'Conversation menu' })
    await act(async () => {
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    const on = await screen.findByRole('menuitem', { name: 'Turn on reply suggestions here' })
    expect(screen.queryByRole('menuitem', { name: 'Turn off reply suggestions here' })).toBeNull()
    fireEvent.click(on)
    await waitFor(() =>
      expect(patchSession).toHaveBeenCalledWith('agent:chief:main', { replySuggest: null }),
    )
  })

  it('hides the reply suggestion items on an old server', async () => {
    currentView = mainView
    currentSessions = [mainSession]
    const view = {
      reach: { kind: 'address', url: 'wss://classify.example.com' },
      status: { kind: 'connected', features: ['hello'] },
    }
    Object.defineProperty(window, 'classify', {
      value: {
        runs: { onChanged: () => () => undefined, list: () => new Promise(() => undefined) },
        connection: {
          classifyServer: { get: async () => view, onChange: () => () => undefined },
        },
      },
      configurable: true,
      writable: true,
    })
    render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const menu = screen.getByRole('button', { name: 'Conversation menu' })
    await act(async () => {
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    expect(await screen.findByRole('menuitem', { name: 'Export' })).toBeTruthy()
    expect(
      screen.queryByRole('menuitem', { name: /^Turn (off|on) reply suggestions here$/ }),
    ).toBeNull()
  })

  it('uses glass only for the bot chip and toggles the bot info panel from it', () => {
    currentView = { kind: 'agent', agentId: 'chief' }
    currentAgent = { id: 'chief', name: 'Chief' }
    const onToggleBotRail = vi.fn()
    const view = (open: boolean) => (
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          botRailOpen={open}
          onToggleBotRail={onToggleBotRail}
        />
      </UiProvider>
    )
    const { rerender } = render(view(false))

    const chip = screen.getByRole('button', { name: 'Bot' })
    expect(chip.classList.contains('glass-chip')).toBe(true)
    expect(chip.querySelector('.avatar')).toBeTruthy()
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(chip.getAttribute('aria-controls')).toBe('bot-info-rail')
    expect(
      screen.getByRole('button', { name: 'Collapse sidebar' }).classList.contains('glass-chip'),
    ).toBe(false)
    expect(
      screen.getByRole('button', { name: 'Conversation menu' }).classList.contains('glass-chip'),
    ).toBe(false)
    expect(screen.queryByRole('button', { name: 'Show bot info panel' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close bot info' })).toBeNull()
    fireEvent.click(chip)
    expect(onToggleBotRail).toHaveBeenCalledTimes(1)

    rerender(view(true))
    expect(screen.getByRole('button', { name: 'Bot' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('renders the Quick chat button for a bot and toggles it', () => {
    currentView = { kind: 'agent', agentId: 'chief' }
    currentAgent = { id: 'chief', name: 'Chief' }
    const onToggleQuickChat = vi.fn()
    const view = (open: boolean) => (
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          quickChatOpen={open}
          onToggleQuickChat={onToggleQuickChat}
        />
      </UiProvider>
    )
    const { rerender } = render(view(false))
    const button = screen.getByRole('button', { name: 'Quick chat (⌘⇧K)' })
    expect(button.getAttribute('aria-controls')).toBe('quick-chat-pane')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button)
    expect(onToggleQuickChat).toHaveBeenCalledTimes(1)

    rerender(view(true))
    expect(
      screen.getByRole('button', { name: 'Quick chat (⌘⇧K)' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('shows Team Chat separately from the team name and every member avatar', () => {
    seedBotTeams([
      {
        id: 'design-review',
        name: 'Design review',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing'],
        sessionKey: 'agent:chief:group-design-review',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    currentView = {
      kind: 'group',
      groupId: 'design-review',
      coordinatorId: 'chief',
      session: { kind: 'existing', key: 'agent:chief:group-design-review' },
    }
    currentAgent = { id: 'chief', name: 'Chief' }
    const { rerender } = render(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    const chip = screen.getByLabelText('Design review, team')
    const label = screen.getByText('Team Chat')
    expect(chip.textContent).toBe('Design review')
    expect(chip.querySelectorAll('.avatar-stack .avatar')).toHaveLength(3)
    expect(chip.contains(label)).toBe(false)

    currentView = {
      kind: 'group',
      groupId: 'missing',
      coordinatorId: 'chief',
      session: { kind: 'existing', key: 'agent:chief:group-missing' },
    }
    rerender(
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          onNewBot={() => {}}
        />
      </UiProvider>,
    )
    expect(screen.getByLabelText('Team, team')).toBeTruthy()
  })

  it('uses glass for the team chip and toggles the team settings rail from it', () => {
    seedBotTeams([
      {
        id: 'design-review',
        name: 'Design review',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research', 'writing'],
        sessionKey: 'agent:chief:group-design-review',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    currentView = {
      kind: 'group',
      groupId: 'design-review',
      coordinatorId: 'chief',
      session: { kind: 'existing', key: 'agent:chief:group-design-review' },
    }
    currentAgent = { id: 'chief', name: 'Chief' }
    const onToggleTeamRail = vi.fn()
    const view = (open: boolean) => (
      <UiProvider container={document.body}>
        <TitleBar
          collapsed={false}
          onToggleCollapsed={() => {}}
          onSearch={() => {}}
          teamRailOpen={open}
          onToggleTeamRail={onToggleTeamRail}
        />
      </UiProvider>
    )
    const { rerender } = render(view(false))
    const chip = screen.getByRole('button', { name: 'Design review, team' })
    expect(chip.classList.contains('glass-chip')).toBe(true)
    expect(chip.classList.contains('context-chip')).toBe(true)
    expect(chip.querySelectorAll('.avatar-stack .avatar')).toHaveLength(3)
    expect(chip.getAttribute('aria-controls')).toBe('team-info-rail')
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(chip)
    expect(onToggleTeamRail).toHaveBeenCalledTimes(1)

    rerender(view(true))
    expect(
      screen.getByRole('button', { name: 'Design review, team' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })
})

describe('TitleBar in Korean', () => {
  afterEach(() => {
    cleanup()
    setCurrentLanguage('en', ['en-US'])
    currentView = null
    currentAgent = null
    resetBotTeamsCache()
  })

  it('labels the toolbar controls in Korean', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    render(
      <UiProvider container={document.body}>
        <TitleBar collapsed onToggleCollapsed={() => {}} onSearch={() => {}} onNewBot={() => {}} />
      </UiProvider>,
    )
    expect(screen.getByRole('button', { name: '사이드바 펼치기' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '새 봇' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '검색 (⌘K)' })).toBeTruthy()
  })

  it('labels team chat in Korean', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    seedBotTeams([
      {
        id: 'design-review',
        name: 'Design review',
        coordinatorId: 'chief',
        memberIds: ['chief', 'research'],
        sessionKey: 'agent:chief:group-design-review',
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    currentView = {
      kind: 'group',
      groupId: 'design-review',
      coordinatorId: 'chief',
      session: { kind: 'existing', key: 'agent:chief:group-design-review' },
    }
    currentAgent = { id: 'chief', name: 'Chief' }
    render(
      <UiProvider container={document.body}>
        <TitleBar collapsed={false} onToggleCollapsed={() => {}} onSearch={() => {}} />
      </UiProvider>,
    )
    expect(screen.getByText('팀 채팅')).toBeTruthy()
    expect(screen.queryByText('Team Chat')).toBeNull()
  })
})
