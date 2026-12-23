// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { parseDefaultsPatch } from '../../shared/server-settings'
import { AssistantContext } from './context'
import { createFakeServerSettings } from './fakeServerSettings'
import { PersonNamePrompt } from './PersonName'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  delete (window as { classify?: unknown }).classify
})

function withServer(serverSettings: ServerSettingsApi, children: ReactNode) {
  const store = createAssistantStore({} as never)
  return render(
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
        serverSettings,
      }}
    >
      <UiProvider container={document.body}>{children}</UiProvider>
    </AssistantContext.Provider>,
  )
}

function withoutName(): ServerSettingsApi {
  const fake = createFakeServerSettings()
  return {
    ...fake,
    snapshot: async () => {
      const next = await fake.snapshot()
      if (next.state !== 'ready') return next
      const { personName: _name, ...rest } = next.defaults
      return { state: 'ready', defaults: rest }
    },
  }
}

describe('first-run name prompt', () => {
  it('prefills the local account name and saves it', async () => {
    Object.assign(window, { classify: { localAccountName: vi.fn(async () => 'Test Person') } })
    const settings = createFakeServerSettings()
    const update = vi.spyOn(settings, 'update')
    withServer(settings, <PersonNamePrompt />)
    expect(await screen.findByText('What should your bots call you?')).toBeTruthy()
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe(
        'Test Person',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ personName: 'Test Person' }))
  })

  it('can be skipped, and stays away once a name is set or the server is old', async () => {
    const settings = createFakeServerSettings()
    const first = withServer(settings, <PersonNamePrompt />)
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(screen.queryByText('What should your bots call you?')).toBeNull()
    first.unmount()

    await settings.update({ personName: 'Test Person' })
    const second = withServer(settings, <PersonNamePrompt />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('What should your bots call you?')).toBeNull()
    second.unmount()

    withServer(withoutName(), <PersonNamePrompt />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('What should your bots call you?')).toBeNull()
  })
})

describe('person name patch', () => {
  it('accepts a trimmed one-line name or null and refuses the rest', () => {
    expect(parseDefaultsPatch({ personName: 'Test Person' })).toEqual({ personName: 'Test Person' })
    expect(parseDefaultsPatch({ personName: null })).toEqual({ personName: null })
    expect(parseDefaultsPatch({ personName: ' Test ' })).toBeNull()
    expect(parseDefaultsPatch({ personName: '' })).toBeNull()
    expect(parseDefaultsPatch({ personName: 'a\nb' })).toBeNull()
    expect(parseDefaultsPatch({ personName: 'x'.repeat(41) })).toBeNull()
  })
})
