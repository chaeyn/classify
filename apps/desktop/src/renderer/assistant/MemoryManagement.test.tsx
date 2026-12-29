// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi } from '../../shared/assistant'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { MemoryManagementApi } from '../../shared/memoryManagement'
import type { MemoryRecordsApi } from '../../shared/memoryRecords'
import type { ServerDevicesApi, ServerDevice } from '../../shared/server-devices'
import { NO_OVERRIDES } from '../../shared/session-settings'
import type { BotTeam } from '../../shared/teamModel'
import { AssistantContext } from './context'
import { createFakeMemory } from './fakeMemory'
import {
  createFakeMemoryManagement,
  type FakeMemoryManagementVariant,
} from './fakeMemoryManagement'
import { setMemoryManagementApi } from './memoryManagementClient'
import { createFakeMemoryRecords, setMemoryRecordsApi } from './memoryRecordsClient'
import { MemorySettings } from './MemorySettings'
import { createAssistantStore } from './store'
import { resetBotTeamsCache, seedBotTeams } from './teams'
import { UiProvider } from './ui'

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', FakeResizeObserver)

const TEAM: BotTeam = {
  id: 'design-review',
  name: 'Design review',
  coordinatorId: 'chief',
  memberIds: ['chief', 'research'],
  sessionKey: 'agent:chief:group-design-review',
  createdAt: 1,
  updatedAt: 1,
}

const DEVICES: readonly ServerDevice[] = [
  {
    id: 'dev-primary',
    kind: 'primary',
    name: 'Home server',
    sshAlias: null,
    pairedAt: null,
    lastSeenAt: null,
    online: true,
    self: false,
  },
  {
    id: 'dev-laptop',
    kind: 'joined',
    name: 'Laptop',
    sshAlias: null,
    pairedAt: null,
    lastSeenAt: null,
    online: true,
    self: false,
  },
]

const ALL_FEATURES = [
  'hello',
  'memory-documents',
  'memory-source-kinds',
  'memory-history',
  'memory-agent-mcp',
  'memory-external-sync',
]

function assistantApi(agent: Partial<Agent> = {}): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({
      index: {
        server: { kind: 'connected' as const },
        agents: [
          {
            id: 'chief',
            name: 'Chief',
            emoji: null,
            title: null,
            isDefault: true,
            status: 'idle' as const,
            unread: 0,
            activity: null,
            ...agent,
          },
        ],
        sessions: [],
        routines: [],
      },
      runs: [],
      subagents: [],
    })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(async () => ({
      models: [],
      settings: NO_OVERRIDES,
      defaults: {
        model: null,
        thinkingLevel: null,
        thinkingLevels: [],
        permissionMode: null,
      },
    })),
    patchSession: vi.fn(async () => ({
      ok: true as const,
      view: {
        models: [],
        settings: NO_OVERRIDES,
        defaults: {
          model: null,
          thinkingLevel: null,
          thinkingLevels: [],
          permissionMode: null,
        },
      },
    })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function devicesApi(): ServerDevicesApi {
  return {
    snapshot: async () => ({
      state: 'ready' as const,
      devices: DEVICES,
      machines: [],
      main: { reach: null, previous: null, handover: null, move: null },
    }),
    onChange: () => () => undefined,
  } as unknown as ServerDevicesApi
}

function connectedTo(
  features: readonly string[],
  clipboard: (text: string) => Promise<void> = async () => undefined,
): void {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: {
      connection: { classifyServer },
      serverDevices: devicesApi(),
      clipboard: { writeText: clipboard },
    },
    configurable: true,
    writable: true,
  })
}

async function renderMemory(
  options: {
    variant?: FakeMemoryManagementVariant
    recordsVariant?: 'records' | 'pending' | 'empty' | 'many'
    features?: readonly string[]
    management?: MemoryManagementApi
    records?: MemoryRecordsApi
    onOpenImport?: () => void
  } = {},
) {
  const records = options.records ?? createFakeMemoryRecords(options.recordsVariant ?? 'records')
  const management =
    options.management ?? createFakeMemoryManagement(options.variant ?? 'full', records)
  setMemoryRecordsApi(records)
  setMemoryManagementApi(management)
  const clipboard = vi.fn(async (_text: string) => undefined)
  connectedTo(options.features ?? ALL_FEATURES, clipboard)
  seedBotTeams([TEAM])
  const store = createAssistantStore(assistantApi())
  store.start()
  await act(async () => {
    await Promise.resolve()
  })
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: createFakeMemory(),
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <MemorySettings onOpenImport={options.onOpenImport} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
  return { records, management, clipboard }
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected element')
  return value
}

function providerCard(label: string): HTMLButtonElement {
  const title = [...document.querySelectorAll('.memory-provider-title')].find((element) =>
    (element.textContent ?? '').startsWith(label),
  )
  return title?.closest('button') as HTMLButtonElement
}

function hubRow(title: string): HTMLButtonElement {
  return screen
    .getByText(title, { selector: '.memory-hub-row-title' })
    .closest('button') as HTMLButtonElement
}

async function selectMenuItem(trigger: HTMLElement, option: string) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  const item = await screen.findByRole('menuitemradio', { name: option })
  fireEvent.click(item)
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  setMemoryRecordsApi(null)
  setMemoryManagementApi(null)
  Reflect.deleteProperty(window, 'classify')
})

describe('memory hub', () => {
  it('shows status, counts, rebuild, navigation rows, and opening import', async () => {
    const onOpenImport = vi.fn()
    const { management } = await renderMemory({ onOpenImport })
    expect(await screen.findByText('Working')).toBeTruthy()
    expect(screen.getByText('Updated just now')).toBeTruthy()
    expect(screen.getByText('13 items')).toBeTruthy()
    expect(screen.getByText('52 chunks')).toBeTruthy()
    expect(hubRow('Overview')).toBeTruthy()
    expect(await screen.findByText('8 active, 2 waiting for review')).toBeTruthy()
    expect(hubRow('History')).toBeTruthy()
    expect(await screen.findByText('Last run: Auto extraction completed')).toBeTruthy()
    expect(hubRow('Sources')).toBeTruthy()
    expect(await screen.findByText('2 sources synced')).toBeTruthy()

    const rebuild = vi.spyOn(management, 'reindex')
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild' }))
    expect(await screen.findByText('Memory rebuilt. Indexed 12 items.')).toBeTruthy()
    expect(rebuild).toHaveBeenCalledWith()

    fireEvent.click(hubRow('Import'))
    expect(onOpenImport).toHaveBeenCalledWith()
  })

  it('shows problem list, updates settings, and toggles switches', async () => {
    const { management } = await renderMemory({ variant: 'attention' })
    expect(await screen.findByText('Needs attention')).toBeTruthy()
    expect(screen.getByText('Some memory is waiting to be indexed.')).toBeTruthy()
    expect(screen.getByText('1 external source has an error.')).toBeTruthy()
    const auto = screen.getByRole('switch', { name: 'Create memories automatically' })
    expect(auto.getAttribute('data-state')).toBe('unchecked')
    const update = vi.spyOn(management, 'settingsUpdate')
    fireEvent.click(auto)
    expect(await screen.findByText('90 days')).toBeTruthy()
    expect(update).toHaveBeenCalledWith({ autoGenerate: true })

    const keep = screen.getByRole('button', { name: /^Keep memory for:/ })
    await selectMenuItem(keep, 'Forever')
    expect(update).toHaveBeenLastCalledWith({ keepDays: null })
    expect(await screen.findByText('Forever')).toBeTruthy()
  })

  it('shows the update-server state for missing features and disables rows', async () => {
    await renderMemory({
      features: ['hello', 'memory-documents', 'memory-external-sync'],
    })
    expect(await screen.findByText('Working')).toBeTruthy()
    expect(hubRow('History').disabled).toBe(true)
    expect(hubRow('Sources').disabled).toBe(true)
    expect(
      screen.getAllByText('This needs a newer Classify Server. Update Classify Server.').length,
    ).toBeGreaterThanOrEqual(3)
  })

  it('copies the stdio config and opens connect when only HTTP is available', async () => {
    const { clipboard } = await renderMemory()
    await screen.findByText('Working')
    fireEvent.click(screen.getByRole('button', { name: 'Copy config' }))
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalled())
    expect(JSON.parse(clipboard.mock.calls[0]?.[0] as string)).toEqual({
      mcpServers: { classify: { command: 'classify', args: ['mcp', 'serve'] } },
    })
    expect(await screen.findByText('Copied')).toBeTruthy()
  })

  it('shows settings save errors inline', async () => {
    const records = createFakeMemoryRecords('records')
    const base = createFakeMemoryManagement('full', records)
    const management: MemoryManagementApi = {
      ...base,
      settingsUpdate: vi.fn(async () => ({
        ok: false as const,
        code: 'failed' as const,
        error: 'Server busy.',
      })),
    }
    await renderMemory({ records, management })
    await screen.findByText('Working')
    fireEvent.click(screen.getByRole('switch', { name: 'Create memories automatically' }))
    expect(await screen.findByText("Couldn't save memory settings: Server busy.")).toBeTruthy()
  })

  it('opens the connect dialog from Copy config when only HTTP is available', async () => {
    await renderMemory({ variant: 'http-only' })
    await screen.findByText('Working')
    fireEvent.click(screen.getByRole('button', { name: 'Copy config' }))
    expect(await screen.findByRole('button', { name: 'Create token' })).toBeTruthy()
    expect(screen.getByText('Create a token first to build the configuration.')).toBeTruthy()
  })
})

describe('connect dialog', () => {
  it('lists tokens, creates a read-only token once, changes presets, copies, and revokes', async () => {
    const { management, clipboard } = await renderMemory()
    await screen.findByText('Working')
    const tokenAdd = vi.spyOn(management, 'tokenAdd')
    const tokenRemove = vi.spyOn(management, 'tokenRemove')
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Connect apps to memory')).toBeTruthy()
    expect(await within(dialog).findByText('Memory')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(tokenAdd).toHaveBeenCalledWith({ name: 'Memory', readOnly: true })
    expect(
      await within(dialog).findByText('Token created. Copy it now; it will not be shown again.'),
    ).toBeTruthy()
    const secret = within(dialog).getByText(/^classify_mcp_/)
    expect(secret.textContent).toBe(`classify_mcp_${'A'.repeat(43)}`)
    expect(within(dialog).getByText(/Authorization: Bearer/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Codex' }))
    expect(within(dialog).getByText(/\[mcp_servers\.classify\]/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy config' }))
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalled())
    expect(String(clipboard.mock.calls.at(-1)?.[0])).toContain('[mcp_servers.classify]')

    const revoke = must(within(dialog).getAllByRole('button', { name: 'Revoke' })[0])
    fireEvent.click(revoke)
    expect(tokenRemove).toHaveBeenCalledWith('mcp1')
    await vi.waitFor(() => expect(within(dialog).queryByText('Revoking…')).toBeNull())
    await vi.waitFor(() =>
      expect(within(dialog).getAllByRole('button', { name: 'Revoke' })).toHaveLength(1),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await within(dialog).findByText('No tokens yet.')).toBeTruthy()
  })
})

describe('memory overview', () => {
  async function openOverview(options?: Parameters<typeof renderMemory>[0]) {
    const rendered = await renderMemory(options)
    await screen.findByText('Working')
    fireEvent.click(hubRow('Overview'))
    await screen.findByRole('button', { name: /^Memory tree:/ })
    return rendered
  }

  it('renders the tree, kinds, document, external files, and scope panels', async () => {
    await openOverview()
    expect(await screen.findByRole('heading', { name: 'Global memory' })).toBeTruthy()
    expect(screen.getByText(/Call the owner Test Person in reports\./)).toBeTruthy()
    expect(screen.getByText('Bots')).toBeTruthy()
    expect(screen.getByText('Teams')).toBeTruthy()
    expect(screen.getByText('Projects')).toBeTruthy()
    expect(screen.getByText('External sources')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Collapse Global' })).toBeTruthy()
    expect(screen.getByText('Preferences', { selector: '.memory-tree-kind span' })).toBeTruthy()

    fireEvent.click(
      must(screen.getByText('Chief', { selector: '.memory-tree-node-label' }).closest('button')),
    )
    expect(await screen.findByRole('heading', { name: 'Bot memory' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Bot memory files' }))
    expect(await screen.findByRole('region', { name: 'Files' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to document' }))

    fireEvent.click(
      must(
        screen
          .getByText('Design review', { selector: '.memory-tree-node-label' })
          .closest('button'),
      ),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Team memory and routing' }))
    expect(await screen.findByRole('region', { name: 'Team memory' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Routing rules' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to document' }))

    fireEvent.click(screen.getByRole('button', { name: 'Expand Aside' }))
    const file = await screen.findByRole('button', { name: 'deploy/checklist.md' })
    fireEvent.click(file)
    expect(await screen.findByText('Read-only source Aside on Home server')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Staging checklist' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })

  it('debounces search results and opens native and external hits', async () => {
    await openOverview()
    const search = screen.getByLabelText('Search memory')
    fireEvent.change(search, { target: { value: 'staging' } })
    expect(await screen.findByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(await screen.findByText('Staging checklist')).toBeTruthy()
    const externalHit = must(screen.getByText('Staging checklist').closest('button'))
    fireEvent.click(externalHit)
    expect(await screen.findByText('Read-only source Aside on Home server')).toBeTruthy()

    fireEvent.click(
      must(screen.getByText('Staging server hostname is test-box.').closest('button')),
    )
    expect(await screen.findByText('Memory entry')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retire' })).toBeTruthy()
  })

  it('saves document edits and renders applied counts and warnings', async () => {
    const { management } = await openOverview()
    const save = vi.spyOn(management, 'documentSave')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const editor = screen.getByLabelText('Memory document') as HTMLTextAreaElement
    const original = editor.value
    expect(original).toContain('# Global memory')
    fireEvent.change(editor, {
      target: {
        value: `${original}\n## Facts\n\n- New fact saved from the editor.\n  {"kind":"fact","retention":"durable","pinned":false}\n`,
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved. 1 added, 0 updated, 0 retired.')).toBeTruthy()
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKind: 'global',
        scopeRef: 'default',
        markdown: expect.stringContaining('New fact saved from the editor.'),
      }),
    )
    expect(screen.queryByLabelText('Memory document')).toBeNull()
    expect(await screen.findByText(/New fact saved from the editor\./)).toBeTruthy()
  })

  it('shows validation errors with line numbers and keeps the editor open', async () => {
    await openOverview({ variant: 'save-invalid' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Line 4: this line is not a memory entry.')).toBeTruthy()
    expect(screen.getByLabelText('Memory document')).toBeTruthy()
  })

  it('shows a conflict banner with Reload', async () => {
    await openOverview({ variant: 'save-conflict' })
    const edit = screen.getByRole('button', { name: 'Edit' })
    fireEvent.click(edit)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('This memory changed on Classify Server.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(screen.queryByLabelText('Memory document')).toBeNull()
  })

  it('asks before discarding unsaved edits when switching nodes', async () => {
    await openOverview()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const editor = screen.getByLabelText('Memory document') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: `${editor.value}\nUnsaved note.\n` } })
    fireEvent.click(
      must(screen.getByText('Chief', { selector: '.memory-tree-node-label' }).closest('button')),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Discard unsaved changes?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Memory document')).toBeTruthy()
    fireEvent.click(
      must(screen.getByText('Chief', { selector: '.memory-tree-node-label' }).closest('button')),
    )
    const second = await screen.findByRole('dialog')
    fireEvent.click(within(second).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByRole('heading', { name: 'Bot memory' })).toBeTruthy()
    expect(screen.queryByLabelText('Memory document')).toBeNull()
  })

  it('lists pending and archived records with approve, reject, and restore', async () => {
    const { records } = await openOverview()
    const approve = vi.spyOn(records, 'approve')
    const restore = vi.spyOn(records, 'restore')
    fireEvent.click(
      must(screen.getByText('Chief', { selector: '.memory-tree-node-label' }).closest('button')),
    )
    await screen.findByRole('heading', { name: 'Bot memory' })
    fireEvent.click(screen.getByRole('button', { name: 'Pending review' }))
    const pending = await screen.findByText('Staging runs use the spare test account.')
    const row = pending.closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }))
    expect(approve).toHaveBeenCalledWith('mem_0000000000000009')
    await vi.waitFor(() =>
      expect(screen.queryByText('Staging runs use the spare test account.')).toBeNull(),
    )
    const pendingDetail = must(screen.getByText('Routine summaries go out at 09:00.').closest('li'))
    fireEvent.click(
      within(pendingDetail as HTMLElement).getByRole('button', {
        name: /Routine summaries go out at 09:00\./,
      }),
    )
    expect(
      await screen.findByText(
        'Routine runs send the morning summary to the team channel at 09:00 local time.',
      ),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Archived' }))
    const retired = await screen.findByText('Staging server hostname is old-box.')
    const archivedRow = retired.closest('li') as HTMLElement
    expect(within(archivedRow).getByText('Retired')).toBeTruthy()
    fireEvent.click(within(archivedRow).getByRole('button', { name: 'Restore' }))
    expect(restore).toHaveBeenCalledWith('mem_000000000000000c')
    await vi.waitFor(() =>
      expect(screen.queryByText('Staging server hostname is old-box.')).toBeNull(),
    )
    expect(screen.getByText('Expired')).toBeTruthy()
    expect(screen.getByText('Superseded')).toBeTruthy()
  })

  it('creates a memory from the New memory form', async () => {
    const { records } = await openOverview()
    const save = vi.spyOn(records, 'save')
    fireEvent.click(screen.getByRole('button', { name: 'New memory' }))
    const form = must(document.querySelector('.memory-overview-form'))
    fireEvent.change(within(form as HTMLElement).getByLabelText('Summary'), {
      target: { value: 'New global fact.' },
    })
    fireEvent.click(within(form as HTMLElement).getByRole('button', { name: 'Save memory' }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'New global fact.', scopeKind: 'global' }),
    )
    expect(await screen.findByText('Saved.')).toBeTruthy()
  })

  it('shows the empty state with Add memory', async () => {
    await openOverview({ variant: 'empty', recordsVariant: 'empty' })
    expect(await screen.findByText('No active memories in this scope yet.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add memory' })).toBeTruthy()
  })

  it('collapses the tree into a compact picker and uses container queries', async () => {
    await openOverview()
    const compact = document.querySelector('.memory-overview-tree-compact') as HTMLElement
    expect(compact).toBeTruthy()
    const picker = within(compact).getByRole('button', { name: /^Memory tree:/ })
    await selectMenuItem(picker, 'Chief, Bots')
    expect(await screen.findByRole('heading', { name: 'Bot memory' })).toBeTruthy()
    const css = readFileSync('src/renderer/assistant/memory-management.css', 'utf8')
    expect(css).toContain('@container (max-width: 560px)')
    expect(css).toContain('.memory-overview-tree-compact')
  })
})

describe('memory sources', () => {
  async function openSources(options?: Parameters<typeof renderMemory>[0]) {
    const rendered = await renderMemory(options)
    await screen.findByText('Working')
    fireEvent.click(hubRow('Sources'))
    await screen.findByText('Connected sources')
    return rendered
  }

  it('lists connected sources, syncs, confirms disabling, clears the index, and removes', async () => {
    const { management } = await openSources()
    expect(await screen.findByText('~/Documents/Aside')).toBeTruthy()
    const asideCard = screen.getByText('~/Documents/Aside').closest('li') as HTMLElement
    expect(within(asideCard).getByText('Synced')).toBeTruthy()
    expect(within(asideCard).getByText('On Home server')).toBeTruthy()
    expect(within(asideCard).getByText('12 files')).toBeTruthy()
    expect(within(asideCard).getByText('34 chunks')).toBeTruthy()
    expect(within(asideCard).getByText('1 blocked secret')).toBeTruthy()
    const obsidianCard = screen.getByText('~/Documents/Obsidian').closest('li') as HTMLElement
    expect(within(obsidianCard).getByText('On Laptop')).toBeTruthy()
    expect(within(obsidianCard).getByText('6 files')).toBeTruthy()

    const sync = vi.spyOn(management, 'sourceSync')
    fireEvent.click(within(asideCard).getByRole('button', { name: 'Sync now' }))
    expect(sync).toHaveBeenCalledWith('src-aside')
    expect(await screen.findByText('Aside synced.')).toBeTruthy()

    const toggle = within(asideCard).getByRole('switch', { name: 'Turn Aside on or off' })
    const set = vi.spyOn(management, 'sourceSet')
    fireEvent.click(toggle)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Turn off this source?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    expect(set).toHaveBeenCalledWith({ id: 'src-aside', enabled: false })
    expect(await screen.findByText('Aside is off.')).toBeTruthy()
    const updatedCard = screen.getByText('~/Documents/Aside').closest('li') as HTMLElement
    expect(within(updatedCard).getByText('Disabled')).toBeTruthy()
    expect(within(updatedCard).getByText('0 files')).toBeTruthy()
    expect(within(updatedCard).getByText('0 chunks')).toBeTruthy()
    expect(
      (within(updatedCard).getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    const remove = vi.spyOn(management, 'sourceRemove')
    fireEvent.click(within(updatedCard).getByRole('button', { name: 'Remove' }))
    const removeDialog = await screen.findByRole('dialog')
    expect(within(removeDialog).getByText('Remove this source?')).toBeTruthy()
    fireEvent.click(within(removeDialog).getByRole('button', { name: 'Remove' }))
    expect(remove).toHaveBeenCalledWith('src-aside')
    expect(await screen.findByText('Removed Aside.')).toBeTruthy()
    await vi.waitFor(() => expect(screen.queryByText('~/Documents/Aside')).toBeNull())
  })

  it('disables unavailable providers with a reason and adds a joined device source', async () => {
    const { management } = await openSources()
    const add = vi.spyOn(management, 'sourceAdd')
    const pickPath = vi.spyOn(management, 'pickPath')
    fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
    const device = await screen.findByRole('button', { name: /^Device:/ })
    await selectMenuItem(device, 'Laptop')
    expect(await screen.findByText('Aside is not installed on Laptop.')).toBeTruthy()
    const asideProvider = screen
      .getByText('Aside is not installed on Laptop.')
      .closest('button') as HTMLButtonElement
    expect(asideProvider.disabled).toBe(true)

    fireEvent.click(providerCard('Folder'))
    expect(screen.getByText('The path is on Laptop.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Choose folder' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '~/Notes' } })
    fireEvent.change(screen.getByLabelText('Label (optional)'), { target: { value: 'Notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }))
    expect(add).toHaveBeenCalledWith({
      kind: 'folder',
      device: 'dev-laptop',
      path: '~/Notes',
      label: 'Notes',
    })
    expect(await screen.findByText('Added Notes.')).toBeTruthy()
    expect(await screen.findByText('~/Notes')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Add source' }))
    await vi.waitFor(() => expect(providerCard('File')).toBeTruthy())
    fireEvent.click(providerCard('File'))
    fireEvent.click(screen.getByRole('button', { name: 'Choose file' }))
    expect(pickPath).toHaveBeenCalledWith('file')
    await vi.waitFor(() =>
      expect((screen.getByLabelText('File path') as HTMLInputElement).value).toBe(
        '/Users/Test/Documents/notes.md',
      ),
    )
  })

  it('shows inline add errors', async () => {
    const records = createFakeMemoryRecords('records')
    const base = createFakeMemoryManagement('full', records)
    const management: MemoryManagementApi = {
      ...base,
      sourceAdd: vi.fn(async () => ({
        ok: false as const,
        code: 'conflict' as const,
        error: 'External sync is off.',
      })),
    }
    await openSources({ records, management })
    fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
    await vi.waitFor(() => expect(providerCard('Folder')).toBeTruthy())
    fireEvent.click(providerCard('Folder'))
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '~/Notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }))
    expect(await screen.findByText("Couldn't add the source: External sync is off.")).toBeTruthy()
  })

  it('runs, removes, and adds exports with the Aside hint', async () => {
    const { management } = await openSources()
    const run = vi.spyOn(management, 'exportRun')
    const remove = vi.spyOn(management, 'exportRemove')
    const add = vi.spyOn(management, 'exportAdd')
    expect(await screen.findByText('Aside export')).toBeTruthy()
    const exportCard = screen.getByText('~/Documents/AsideExport').closest('li') as HTMLElement
    expect(within(exportCard).getByText('Idle')).toBeTruthy()
    fireEvent.click(within(exportCard).getByRole('button', { name: 'Run now' }))
    expect(run).toHaveBeenCalledWith('exp-1')
    expect(await screen.findByText('Exported to Aside export.')).toBeTruthy()

    fireEvent.click(within(exportCard).getByRole('button', { name: 'Remove' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Remove this export?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(remove).toHaveBeenCalledWith('exp-1')
    await vi.waitFor(() => expect(screen.queryByText('~/Documents/AsideExport')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'Add export' }))
    fireEvent.change(screen.getByLabelText('Folder path'), { target: { value: '~/Out' } })
    fireEvent.change(screen.getByLabelText('Label (optional)'), { target: { value: 'New export' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add export' }))
    expect(add).toHaveBeenCalledWith({
      device: 'dev-primary',
      path: '~/Out',
      label: 'New export',
    })
    expect(
      await screen.findByText(
        'In Aside, add this folder under Settings > Memories > Sources with write access Never.',
      ),
    ).toBeTruthy()
    expect(await screen.findByText('~/Out')).toBeTruthy()
  })

  it('shows the update-server state for exports when the feature is missing', async () => {
    await openSources({
      features: ['hello', 'memory-documents', 'memory-source-kinds'],
    })
    expect(await screen.findByText('~/Documents/Aside')).toBeTruthy()
    expect(
      screen.getByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
  })
})

describe('memory history', () => {
  async function openHistory(options?: Parameters<typeof renderMemory>[0]) {
    const rendered = await renderMemory(options)
    await screen.findByText('Working')
    fireEvent.click(hubRow('History'))
    await screen.findByRole('heading', { name: 'History' })
    return rendered
  }

  it('groups runs by server-local day and shows metadata for each status', async () => {
    await openHistory()
    expect(await screen.findByText('Today')).toBeTruthy()
    expect(screen.getByText('Yesterday')).toBeTruthy()
    expect(screen.getByText('Manual cleanup')).toBeTruthy()
    expect(screen.getAllByText('Auto extraction').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('Daily cleanup').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('3 changes')).toBeTruthy()
    expect(screen.getByText('2 added')).toBeTruthy()
    expect(screen.getAllByText('1 retired').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('2 s')).toBeTruthy()
    expect(screen.getByText('Bot Chief')).toBeTruthy()
    expect(screen.getByText('No new activity since the last cleanup.')).toBeTruthy()
    expect(screen.getByText('The model took too long to answer.')).toBeTruthy()
    expect(screen.getByText('Undone')).toBeTruthy()
    expect(screen.getByText(/Next run/)).toBeTruthy()
  })

  it('runs cleanup manually and refreshes the list', async () => {
    const { management } = await openHistory()
    const run = vi.spyOn(management, 'consolidateRun')
    fireEvent.click(screen.getByRole('button', { name: 'Run cleanup now' }))
    expect(run).toHaveBeenCalledWith()
    expect(await screen.findByText('Cleanup finished.')).toBeTruthy()
    expect(screen.getAllByText('Manual cleanup').length).toBeGreaterThanOrEqual(2)
  })

  it('shows failed runs, precondition errors, and the no-model warning', async () => {
    await openHistory({ variant: 'history-failed' })
    const failedButton = screen.getByRole('button', { name: 'Run cleanup now' })
    fireEvent.click(failedButton)
    expect(
      await screen.findByText('Cleanup failed: The model could not merge these memories.'),
    ).toBeTruthy()
    cleanup()

    await openHistory({ variant: 'no-fast-model' })
    expect(await screen.findByText('Automatic runs are off.')).toBeTruthy()
    expect(screen.getByText('Cleanup needs a fast model configured.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run cleanup now' }))
    expect(await screen.findByText('Configure a fast model before running cleanup.')).toBeTruthy()
  })

  it('expands consolidation details, views the log, and undoes with confirmation', async () => {
    const { management } = await openHistory()
    const log = vi.spyOn(management, 'consolidateLog')
    const undo = vi.spyOn(management, 'consolidateUndo')
    fireEvent.click(must(screen.getByText('Manual cleanup').closest('button')))
    expect(await screen.findByText('Started')).toBeTruthy()
    expect(screen.getByText('Finished')).toBeTruthy()
    expect(screen.getByText('Duration')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View log' }))
    expect(log).toHaveBeenCalledWith({ run: 'run-con-1' })
    expect(await screen.findByText(/# Memory cleanup 2030-01-15/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide log' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Undo this cleanup?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledWith('run-con-1')
    expect(await screen.findByText('Undid 2 changes. Skipped 1.')).toBeTruthy()
    await vi.waitFor(() => expect(screen.getAllByText('Undone').length).toBeGreaterThanOrEqual(2))
  })

  it('loads more pages and shows the empty state', async () => {
    const { management } = await openHistory()
    const history = vi.spyOn(management, 'history')
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(history).toHaveBeenLastCalledWith({ limit: 30, cursor: 'page-2' })
    expect(await screen.findByText(/Jan 11, 2030/)).toBeTruthy()
    cleanup()

    await renderMemory({ variant: 'empty', recordsVariant: 'empty' })
    await screen.findByText('Working')
    expect(await screen.findByText('No runs yet')).toBeTruthy()
    fireEvent.click(hubRow('History'))
    expect(await screen.findByText('No memory activity yet.')).toBeTruthy()
    expect(screen.getByText('Automatic runs are off.')).toBeTruthy()
  })
})

describe('old server fallback', () => {
  it('renders the previous structured memory screen when memory-documents is missing', async () => {
    await renderMemory({ features: ['hello'] })
    expect(await screen.findByText('Staging server hostname is test-box.')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Scope' })).toBeTruthy()
    expect(screen.queryByText('Manage memory')).toBeNull()
  })
})
