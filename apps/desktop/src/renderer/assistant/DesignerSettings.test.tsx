// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantContext } from './context'
import { DesignerSettings } from './DesignerSettings'
import type { AssistantStore } from './store'

afterEach(cleanup)

function renderSettings(get: () => Promise<unknown>, set: (enabled: boolean) => Promise<unknown>) {
  const store = {
    designerWeeklyGet: get,
    designerWeeklySet: set,
  } as unknown as AssistantStore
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
      <DesignerSettings />
    </AssistantContext.Provider>,
  )
}

describe('DesignerSettings', () => {
  it('shows the weekly check and turns it on', async () => {
    const set = vi.fn(async (enabled: boolean) => ({
      ok: true as const,
      state: {
        enabled,
        lastRunAt: '2026-12-08T05:00:00.000Z',
        nextRunAt: '2026-12-15T05:00:00.000Z',
      },
    }))
    renderSettings(
      async () => ({
        ok: true as const,
        state: { enabled: false, lastRunAt: null, nextRunAt: null },
      }),
      set,
    )
    const toggle = await screen.findByRole('switch', { name: 'Weekly check' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(set).toHaveBeenCalledWith(true)
    expect(await screen.findByText(/Last check:/)).toBeTruthy()
    expect(screen.getByText(/Next check:/)).toBeTruthy()
  })
})
