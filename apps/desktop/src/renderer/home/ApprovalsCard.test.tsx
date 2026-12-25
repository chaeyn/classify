// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex } from '../../shared/assistant'
import type { ApprovalRequest, ApprovalsApi, ApprovalsSnapshot } from '../../shared/approvals'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext } from '../assistant/context'
import { createAssistantStore } from '../assistant/store'
import { UiProvider } from '../assistant/ui'
import { ApprovalsCard } from './ApprovalsCard'

const agent = (id: string, name: string, isDefault = false): Agent => ({
  id,
  name,
  emoji: null,
  title: null,
  isDefault,
  status: 'idle',
  unread: 0,
  activity: null,
})

const INDEX: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [agent('pm', 'Classify PM', true), agent('ui', 'Classify UI')],
  sessions: [
    {
      key: 'agent:pm:main',
      agentId: 'pm',
      title: 'Main',
      preview: '',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
    {
      key: 'agent:ui:main',
      agentId: 'ui',
      title: 'Main',
      preview: '',
      updatedAt: 1,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

const api = {
  snapshot: vi.fn(async () => ({ index: INDEX, runs: [], subagents: [] })),
  openSession: vi.fn(async () => []),
  readSession: vi.fn(async () => []),
  send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
  abort: vi.fn(async () => undefined),
  controls: vi.fn(() => new Promise<never>(() => undefined)),
  patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
  react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
  listReactions: vi.fn(async () => ({})),
  setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
  updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
  runRoutine: vi.fn(async () => ({ ok: true as const })),
  openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session' })),
  deleteAgent: vi.fn(async () => ({ ok: true as const })),
  subscribe: vi.fn(() => () => undefined),
} satisfies AssistantApi

const request = (extra: Partial<ApprovalRequest>): ApprovalRequest => ({
  id: 'ap',
  kind: 'plugin',
  agentId: 'pm',
  sessionKey: 'agent:pm:main',
  action: 'shell',
  detail: null,
  target: 'shell',
  severity: null,
  createdAtMs: Date.now() - 60_000,
  expiresAtMs: null,
  ...extra,
})

const PENDING: ApprovalRequest[] = [
  request({
    id: 'draft',
    kind: 'draft',
    agentId: 'ui',
    sessionKey: 'agent:ui:main',
    action: 'gmail/send_message',
    detail: 'Send the weekly note',
  }),
  request({ id: 'danger', kind: 'exec', action: 'rm -rf build', severity: 'high' }),
  request({ id: 'ask', kind: 'plugin', action: 'read_file' }),
  request({ id: 'fourth', kind: 'plugin', action: 'list_dir', agentId: 'ui' }),
]

async function renderCard(snapshot: ApprovalsSnapshot = { state: 'connected', pending: PENDING }) {
  window.localStorage.clear()
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe('agent:pm:main'))
  const resolve = vi.fn(async () => ({ ok: true as const }))
  const approvals: ApprovalsApi = {
    snapshot: vi.fn(async () => snapshot),
    onChange: () => () => undefined,
    resolve,
    edit: vi.fn(),
  }
  ;(window as { classify?: unknown }).classify = { approvals }
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: true,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={document.body}>
        <ApprovalsCard />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await waitFor(() => expect(approvals.snapshot).toHaveBeenCalled())
  await waitFor(() =>
    expect(document.querySelector('.home-approval-list, .home-empty-text')).toBeTruthy(),
  )
  return { store, resolve }
}

beforeEach(() => setCurrentLanguage('en', ['en-US']))

afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
  delete (window as { classify?: unknown }).classify
  window.localStorage.clear()
})

describe('ApprovalsCard', () => {
  it('shows three pending rows with kind labels and a full sheet', async () => {
    await renderCard()
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    const draftRow = rows[0] as HTMLElement
    expect(within(draftRow).getByRole('button', { name: 'Send' })).toBeTruthy()
    expect(within(draftRow).getByRole('button', { name: 'Discard' })).toBeTruthy()
    expect(screen.getByText('Send the weekly note')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(4)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('confirms destructive approvals before resolving and shows the outcome', async () => {
    const { resolve } = await renderCard()
    const danger = screen.getByText('rm -rf build').closest('li') as HTMLElement
    const approve = within(danger).getByRole('button', { name: 'Approve' })
    fireEvent.click(approve)
    expect(within(danger).getByRole('button', { name: 'Approve anyway?' })).toBeTruthy()
    expect(resolve).not.toHaveBeenCalled()
    fireEvent.click(within(danger).getByRole('button', { name: 'Approve anyway?' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('danger', 'allow-once'))
    await waitFor(() => expect(within(danger).getByText('Approved')).toBeTruthy())
  })

  it('sends a draft and resolves standard rows in one click', async () => {
    const { resolve } = await renderCard()
    const draft = screen.getByText('Send the weekly note').closest('li') as HTMLElement
    fireEvent.click(within(draft).getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('draft', 'send'))

    const ask = screen.getByText('read_file').closest('li') as HTMLElement
    fireEvent.click(within(ask).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('ask', 'allow-once'))
  })

  it('opens the originating chat from View', async () => {
    const { store } = await renderCard()
    const draft = screen.getByText('Send the weekly note').closest('li') as HTMLElement
    fireEvent.click(within(draft).getByRole('button', { name: 'View' }))
    expect(store.getState().view?.kind).toBe('agent')
    expect(store.getState().view?.session?.key).toBe('agent:ui:main')
  })

  it('shows the empty state', async () => {
    await renderCard({ state: 'connected', pending: [] })
    await waitFor(() => expect(screen.getByText('Nothing needs a decision.')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })
})
