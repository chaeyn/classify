// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { ClassifyServerReach, ClassifyServerView } from '../../shared/connection'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantApp } from './AssistantPanel'
import { ConnectionSettings } from './ConnectionSettings'
import { listToasts, resetToasts } from './toasts'

afterEach(() => {
  cleanup()
  resetToasts()
  setCurrentLanguage('en', ['en-US'])
  delete (window as { classify?: unknown }).classify
})

const URL = 'wss://classify.example.com'
const ADDRESS: ClassifyServerReach = { kind: 'address', url: URL }
const PAIR_PARAMS =
  's=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https%3A%2F%2Frelay.example.com&c=ABCDE-FGHJK'
const PAIR_LINK = `maru://pair?${PAIR_PARAMS}`
const CLASSIFY_PAIR_LINK = `classify://pair?${PAIR_PARAMS}`
const ADDRESS_PAIR_LINK = `classify://pair?u=${encodeURIComponent(URL)}&c=ABCDE-FGHJK`
const PAIR_REACH: ClassifyServerReach = {
  kind: 'key',
  server: 'abcdefghijklmnopqrstuvwxyz',
  publicKey: 'MCowBQYDK2VwAyEA',
  relays: ['https://relay.example.com'],
}
const REVOKED: ClassifyServerView = {
  reach: ADDRESS,
  status: {
    kind: 'refused',
    code: 'revoked',
    reason: 'This device was revoked on the server. Pair it again to reconnect.',
  },
}

function classifyServerApi(initial: ClassifyServerView = { reach: null, status: { kind: 'off' } }) {
  let current = initial
  let listener: ((view: ClassifyServerView) => void) | null = null
  const set = (next: ClassifyServerView) => {
    current = next
    listener?.(next)
  }
  return {
    get: vi.fn(async () => current),
    pair: vi.fn(async ({ url, code }: { url: string; code: string }) => {
      if (code !== 'GOOD01') {
        return { ok: false as const, error: 'The pairing code is unknown, used, or expired.' }
      }
      set({ reach: { kind: 'address', url }, status: { kind: 'connecting' } })
      return { ok: true as const, view: current }
    }),
    pairLink: vi.fn(async (link: string) => {
      if (!link.includes('c=ABCDE-FGHJK')) {
        return { ok: false as const, error: 'Paste a valid Classify pairing link.' }
      }
      set({ reach: PAIR_REACH, status: { kind: 'connecting' } })
      return { ok: true as const, view: current }
    }),
    remove: vi.fn(async () => {
      set({ reach: null, status: { kind: 'off' } })
      return current
    }),
    move: vi.fn(
      async (
        reach: ClassifyServerReach,
      ): Promise<{ ok: true; view: ClassifyServerView } | { ok: false; error: string }> => {
        if (reach.kind === 'ssh' && reach.host === 'password-box') {
          return {
            ok: false,
            error: 'ssh to password-box asks for a password. Set up a key, or use an address.',
          }
        }
        set({ reach, status: { kind: 'connecting' } })
        return { ok: true, view: current }
      },
    ),
    onChange: vi.fn((next: (view: ClassifyServerView) => void) => {
      listener = next
      return () => {
        listener = null
      }
    }),
    set,
  }
}

function disconnectedAssistant(): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({
      index: {
        agents: [],
        sessions: [],
        routines: [],
      },
      runs: [],
      subagents: [],
    })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function expectNoLegacyRows() {
  expect(screen.queryByText('Token')).toBeNull()
  expect(screen.queryByText('Cloudflare Access (optional)')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Copy diagnostics' })).toBeNull()
  expect(screen.queryByText('This device')).toBeNull()
}

describe('Connection settings', () => {
  it('opens from the empty state with the Classify Server card only', async () => {
    const classifyServer = classifyServerApi()
    render(
      <AssistantApp
        api={disconnectedAssistant()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={{ classifyServer }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Open Connection settings' }))
    const settings = within(await screen.findByRole('dialog', {}, { timeout: 5000 }))
    expect(await settings.findByRole('textbox', { name: 'Classify Server address' })).toBeTruthy()
    expect(settings.getAllByRole('heading').map((item) => item.textContent)).toContain(
      'Classify Server',
    )
    expectNoLegacyRows()
  })

  it('pairs a Classify Server while off and shows a refused code', async () => {
    const classifyServer = classifyServerApi()
    render(<ConnectionSettings api={{ classifyServer }} />)
    const address = await screen.findByRole('textbox', { name: 'Classify Server address' })
    expect(screen.getByText('Pair a server to see its bots.')).toBeTruthy()
    const pair = screen.getByRole('button', { name: 'Pair' }) as HTMLButtonElement
    expect(pair.disabled).toBe(true)

    fireEvent.change(address, { target: { value: 'https://classify.example.com' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Pairing code' }), {
      target: { value: 'USED01' },
    })
    expect(pair.disabled).toBe(true)
    fireEvent.change(address, { target: { value: URL } })
    fireEvent.click(pair)
    const pairingError = await screen.findByText('The pairing code is unknown, used, or expired.')
    expect(pairingError.classList.contains('status-line')).toBe(true)
    expect(pairingError.getAttribute('role')).toBe('status')
    expect(pairingError.parentElement?.classList.contains('settings-card')).toBe(true)

    fireEvent.change(screen.getByRole('textbox', { name: 'Pairing code' }), {
      target: { value: 'GOOD01' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
    expect(await screen.findByText(URL)).toBeTruthy()
    expect(classifyServer.pair).toHaveBeenLastCalledWith({ url: URL, code: 'GOOD01' })
    expectNoLegacyRows()
  })

  it('shows the paired server, its live status, and removes it', async () => {
    const classifyServer = classifyServerApi({ reach: ADDRESS, status: { kind: 'connected' } })
    render(<ConnectionSettings api={{ classifyServer }} />)
    expect(await screen.findByText(URL)).toBeTruthy()
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText('Runs the bots in your sidebar.')).toBeTruthy()
    expectNoLegacyRows()

    act(() =>
      classifyServer.set({
        reach: ADDRESS,
        status: { kind: 'reconnecting', retryInMs: 4000, reason: 'socket closed' },
      }),
    )
    expect(screen.getByText('Reconnecting in 4 s')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByRole('textbox', { name: 'Classify Server address' })).toBeTruthy()
    expect(classifyServer.remove).toHaveBeenCalledTimes(1)
  })

  it('points the paired server at a new address without pairing again', async () => {
    const classifyServer = classifyServerApi({ reach: ADDRESS, status: { kind: 'connected' } })
    render(<ConnectionSettings api={{ classifyServer }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change address' }))
    const address = screen.getByRole('textbox', { name: 'New server address' })
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(address, { target: { value: 'not an address' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(address, { target: { value: 'wss://new.example.com' } })
    fireEvent.click(save)
    expect(await screen.findByText('wss://new.example.com')).toBeTruthy()
    expect(classifyServer.move).toHaveBeenCalledWith({
      kind: 'address',
      url: 'wss://new.example.com',
    })
    expect(classifyServer.pair).not.toHaveBeenCalled()
  })

  it('reaches the server over ssh and shows the host', async () => {
    const classifyServer = classifyServerApi({ reach: ADDRESS, status: { kind: 'connected' } })
    render(<ConnectionSettings api={{ classifyServer }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change address' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Over ssh' }))
    const host = screen.getByRole('textbox', { name: 'ssh host' })
    const port = screen.getByRole('textbox', { name: 'Server port' }) as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(port.value).toBe('8787')
    expect(save.disabled).toBe(true)
    fireEvent.change(host, { target: { value: '-oProxyCommand=x' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(host, { target: { value: 'test-box' } })
    fireEvent.change(port, { target: { value: '99999' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(port, { target: { value: '8787' } })
    fireEvent.click(save)
    expect(await screen.findByText('ssh to test-box')).toBeTruthy()
    expect(classifyServer.move).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box', port: 8787 })
  })

  it('keeps the form open with the reason when the new reach fails its check', async () => {
    const classifyServer = classifyServerApi({ reach: ADDRESS, status: { kind: 'connected' } })
    render(<ConnectionSettings api={{ classifyServer }} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change address' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Over ssh' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'ssh host' }), {
      target: { value: 'password-box' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const reason = await screen.findByText(/asks for a password/)
    expect(reason.classList.contains('status-line')).toBe(true)
    expect(reason.getAttribute('role')).toBe('status')
    expect(reason.parentElement?.classList.contains('settings-card')).toBe(true)
    expect(reason.closest('[data-tone]')?.getAttribute('data-tone')).toBe('error')
    expect(screen.getByRole('textbox', { name: 'ssh host' })).toBeTruthy()
    expect(screen.queryByText('ssh to password-box')).toBeNull()
  })

  it('shows why the server refused this device', async () => {
    render(<ConnectionSettings api={{ classifyServer: classifyServerApi(REVOKED) }} />)
    expect(await screen.findByText(/was revoked on the server/)).toBeTruthy()
    expect(screen.getByText(/was revoked on the server/).closest('.status-line')).toBeTruthy()
    expect(
      screen
        .getByText(/was revoked on the server/)
        .closest('[data-tone]')
        ?.getAttribute('data-tone'),
    ).toBe('error')
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })

  it('says pairing needs the desktop app in the browser preview', () => {
    render(<ConnectionSettings api={null} />)
    expect(screen.getByText('Browser preview')).toBeTruthy()
    expectNoLegacyRows()
  })

  it('shows the pairing form in Korean', async () => {
    setCurrentLanguage('ko', ['ko-KR'])
    render(<ConnectionSettings api={{ classifyServer: classifyServerApi() }} />)
    expect(await screen.findByRole('textbox', { name: '페어링 코드' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '페어링' })).toBeTruthy()
  })

  it('validates the pairing link inline and accepts both schemes', async () => {
    const classifyServer = classifyServerApi()
    render(<ConnectionSettings api={{ classifyServer }} />)
    const input = (await screen.findByRole('textbox', {
      name: 'Pairing link',
    })) as HTMLInputElement
    const pair = screen.getByRole('button', { name: 'Pair with link' }) as HTMLButtonElement
    expect(input.placeholder).toBe('classify://pair?...')
    expect(pair.disabled).toBe(true)

    fireEvent.change(input, { target: { value: 'not a link' } })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('Enter a valid pairing link.')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(alert.id)
    expect(pair.disabled).toBe(true)

    fireEvent.change(input, { target: { value: PAIR_LINK } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input.getAttribute('aria-invalid')).not.toBe('true')
    expect(pair.disabled).toBe(false)

    fireEvent.change(input, { target: { value: CLASSIFY_PAIR_LINK } })
    expect(pair.disabled).toBe(false)
    fireEvent.click(pair)
    expect(await screen.findByText('maru://abcdefghijklmnopqrstuvwxyz')).toBeTruthy()
    expect(classifyServer.pairLink).toHaveBeenCalledWith(CLASSIFY_PAIR_LINK)
  })

  it('accepts an address pairing link in the pairing field', async () => {
    const classifyServer = classifyServerApi()
    render(<ConnectionSettings api={{ classifyServer }} />)
    const input = (await screen.findByRole('textbox', {
      name: 'Pairing link',
    })) as HTMLInputElement
    expect(screen.getByText(/Address and Connect links both work/)).toBeTruthy()
    fireEvent.change(input, { target: { value: ADDRESS_PAIR_LINK } })
    expect(screen.queryByRole('alert')).toBeNull()
    const pair = screen.getByRole('button', { name: 'Pair with link' }) as HTMLButtonElement
    expect(pair.disabled).toBe(false)
    fireEvent.click(pair)
    await vi.waitFor(() => expect(classifyServer.pairLink).toHaveBeenCalledWith(ADDRESS_PAIR_LINK))
  })

  it('rejects an address pairing link with an unsafe address inline', async () => {
    const classifyServer = classifyServerApi()
    render(<ConnectionSettings api={{ classifyServer }} />)
    const input = (await screen.findByRole('textbox', {
      name: 'Pairing link',
    })) as HTMLInputElement
    const pair = screen.getByRole('button', { name: 'Pair with link' }) as HTMLButtonElement

    fireEvent.change(input, {
      target: {
        value: `classify://pair?u=${encodeURIComponent('http://classify.example.com')}&c=ABCDE-FGHJK`,
      },
    })
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid pairing link.')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(pair.disabled).toBe(true)
  })

  it('fills in a deep-linked pairing link and starts pairing', async () => {
    const classifyServer = classifyServerApi()
    classifyServer.pairLink = vi.fn(
      (_link: string) =>
        new Promise<never>(() => {
          return undefined
        }),
    ) as typeof classifyServer.pairLink
    render(
      <ConnectionSettings
        api={{ classifyServer }}
        pairLink={{ id: 1, link: CLASSIFY_PAIR_LINK }}
      />,
    )
    const input = (await screen.findByRole('textbox', {
      name: 'Pairing link',
    })) as HTMLInputElement
    expect(input.value).toBe(CLASSIFY_PAIR_LINK)
    await vi.waitFor(() => expect(classifyServer.pairLink).toHaveBeenCalledWith(CLASSIFY_PAIR_LINK))
    expect((await screen.findByRole('status')).textContent).toContain('Pairing…')
    for (const button of screen.getAllByRole('button', { name: 'Pairing…' })) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
  })

  it('does not replace an existing pairing from a deep-link when already paired', async () => {
    const classifyServer = classifyServerApi({ reach: ADDRESS, status: { kind: 'connected' } })
    render(<ConnectionSettings api={{ classifyServer }} pairLink={{ id: 1, link: PAIR_LINK }} />)
    expect(await screen.findByText(URL)).toBeTruthy()
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toContain(
        'This device is already paired. Remove the current pairing to pair with a link.',
      ),
    )
    expect(classifyServer.pairLink).not.toHaveBeenCalled()
    expect(screen.getByText(URL)).toBeTruthy()
  })

  it('opens Connection settings and prefills when a pair link arrives from the app menu', async () => {
    const classifyServer = classifyServerApi()
    let pending: string | null = CLASSIFY_PAIR_LINK
    ;(window as { classify?: unknown }).classify = {
      platform: 'linux',
      runs: {
        list: async () => ({ locations: [], runs: [], terminals: [] }),
        onChanged: () => () => undefined,
      },
      appMenu: {
        onAction: () => () => undefined,
        onInvite: () => () => undefined,
        takeInvite: async () => null,
        onPairLink: () => () => undefined,
        takePairLink: async () => {
          const value = pending
          pending = null
          return value
        },
      },
    }
    render(
      <AssistantApp
        api={disconnectedAssistant()}
        platform="linux"
        versions={null}
        hasApprovals={false}
        connection={{ classifyServer }}
      />,
    )
    const settings = within(await screen.findByRole('dialog', {}, { timeout: 5000 }))
    const input = (await settings.findByRole('textbox', {
      name: 'Pairing link',
    })) as HTMLInputElement
    expect(input.value).toBe(CLASSIFY_PAIR_LINK)
    await vi.waitFor(() => expect(classifyServer.pairLink).toHaveBeenCalledWith(CLASSIFY_PAIR_LINK))
  })
})
