// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import { AssistantContext } from './context'
import { createFakeConnectors } from './fakeConnectors'
import { SettingsModal } from './SettingsModal'
import type { SettingsSection } from './Sidebar'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

function api(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({
      index: { server: { kind: 'connected' as const }, agents: [], sessions: [], routines: [] },
      runs: [],
      subagents: [],
    })),
    subscribe: vi.fn(() => () => undefined),
  } as unknown as AssistantApi
}

async function renderSettings(section: SettingsSection) {
  const store = createAssistantStore(api())
  store.start()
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
        serverConnectors: createFakeConnectors(),
      }}
    >
      <UiProvider container={null}>
        <SettingsModal
          section={section}
          connection={null}
          onSectionChange={() => undefined}
          onClose={() => undefined}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  await act(async () => undefined)
}

describe('Settings without Connectors', () => {
  it('has no Connectors item and falls back to General when connectors is requested', async () => {
    await renderSettings('connectors' as SettingsSection)

    expect(screen.queryByRole('tab', { name: 'Connectors' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open Connect apps' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy()
    expect(screen.getByRole('tabpanel', { name: 'General' })).toBeTruthy()
  })

  it('does not find a connector setting in search', async () => {
    await renderSettings('general')

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'connector' },
    })

    expect(screen.queryByRole('tab', { name: /Connectors/ })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('No settings found.')
  })
})
