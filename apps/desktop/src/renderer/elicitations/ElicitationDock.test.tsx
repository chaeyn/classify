// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ElicitationAnswerResult,
  ElicitationRequest,
  ElicitationsSnapshot,
} from '../../shared/elicitations'
import { ElicitationDock } from './ElicitationDock'

const FORM: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: {
      type: 'boolean',
      title: 'Post the reply',
      description: 'Google Drive posts this reply in the comment thread.',
    },
    note: {
      type: 'string',
      title: 'Reply text',
      description: 'Shown under the comment.',
      minLength: 3,
      maxLength: 20,
    },
    visibility: {
      type: 'string',
      title: 'Visibility',
      oneOf: [
        { const: 'everyone', title: 'Everyone in the thread' },
        { const: 'mentioned', title: 'Only mentioned people' },
      ],
    },
    mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
    count: { type: 'integer', title: 'Extra replies', minimum: 1, maximum: 5 },
    notify: { type: 'boolean', title: 'Also notify' },
    details: { type: 'string' },
  },
  required: ['confirm', 'note', 'visibility'],
}

function item(overrides: Partial<ElicitationRequest> = {}): ElicitationRequest {
  const now = Date.now()
  return {
    id: 'el-1',
    agentId: 'scout',
    conversationId: 'scout-main',
    sessionKey: 'agent:scout:main',
    connectionId: 'drive-work',
    connector: 'drive-mcp',
    label: 'work',
    address: 'drive-mcp/work',
    tool: 'add_comment_reply',
    message: 'Google Drive asks you to confirm this reply.',
    requestedSchema: FORM,
    state: 'pending',
    createdAtMs: now,
    expiresAtMs: now + 600_000,
    decidedBy: null,
    decidedAtMs: null,
    ...overrides,
  }
}

type Answer = (
  id: string,
  action: 'accept' | 'decline' | 'cancel',
  content?: Record<string, unknown>,
) => Promise<ElicitationAnswerResult>

function stub(initial: ElicitationsSnapshot, answer?: Answer) {
  let snapshot = initial
  const listeners = new Set<(next: ElicitationsSnapshot) => void>()
  const answerMock = vi.fn<Answer>(answer ?? (() => Promise.resolve({ ok: true })))
  vi.stubGlobal('classify', {
    elicitations: {
      snapshot: () => Promise.resolve(snapshot),
      onChange: (listener: (next: ElicitationsSnapshot) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      answer: answerMock,
    },
  })
  return {
    answer: answerMock,
    push(next: ElicitationsSnapshot) {
      snapshot = next
      for (const listener of listeners) listener(next)
    },
  }
}

function renderDock(overrides: Partial<Parameters<typeof ElicitationDock>[0]> = {}) {
  return render(
    <ElicitationDock sessionKeys={['agent:scout:main']} botName="Scout" {...overrides} />,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ElicitationDock', () => {
  it('shows the request in the open chat with titles, descriptions, and the connection', async () => {
    stub({
      state: 'connected',
      pending: [
        item(),
        item({
          id: 'el-other',
          sessionKey: 'agent:other:main',
          message: 'Another conversation asks something.',
        }),
      ],
      resolved: [],
    })
    renderDock()

    expect(await screen.findByText('Scout is waiting for confirmation')).toBeTruthy()
    expect(screen.getByText('Google Drive asks you to confirm this reply.')).toBeTruthy()
    expect(screen.queryByText('Another conversation asks something.')).toBeNull()
    expect(screen.getByText('work')).toBeTruthy()
    expect(screen.getByText('add_comment_reply').getAttribute('title')).toBe('add_comment_reply')
    expect(screen.getByText('Post the reply')).toBeTruthy()
    expect(screen.getByText('Google Drive posts this reply in the comment thread.')).toBeTruthy()
    expect(screen.getByText('Shown under the comment.')).toBeTruthy()
    expect(screen.getByLabelText('details')).toBeTruthy()
  })

  it('checks required fields and sends only present and filled keys', async () => {
    const h = stub({ state: 'connected', pending: [item()], resolved: [] })
    renderDock()
    await screen.findByText('Scout is waiting for confirmation')

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(h.answer).not.toHaveBeenCalled()
    expect(screen.getByText('Reply text is required.')).toBeTruthy()
    expect(screen.getByText('Visibility is required.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/Reply text/), { target: { value: 'Looks good' } })
    fireEvent.change(screen.getByLabelText(/Visibility/), { target: { value: '0' } })
    expect(screen.queryByText('Reply text is required.')).toBeNull()
    expect(screen.queryByText('Visibility is required.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(h.answer).toHaveBeenCalledWith('el-1', 'accept', {
        confirm: false,
        note: 'Looks good',
        visibility: 'everyone',
      }),
    )
  })

  it('validates text length, integers, and ranges, and includes booleans and choices', async () => {
    const h = stub({ state: 'connected', pending: [item()], resolved: [] })
    renderDock()
    await screen.findByText('Scout is waiting for confirmation')

    fireEvent.change(screen.getByLabelText(/Reply text/), { target: { value: 'ab' } })
    fireEvent.change(screen.getByLabelText(/Visibility/), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText(/Extra replies/), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(screen.getByText('Reply text must be at least 3 characters.')).toBeTruthy()
    expect(screen.getByText('Extra replies must be an integer.')).toBeTruthy()
    expect(h.answer).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(/Extra replies/), { target: { value: '0' } })
    expect(screen.getByText('Extra replies must be at least 1.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Extra replies/), { target: { value: '9' } })
    expect(screen.getByText('Extra replies must be at most 5.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Extra replies/), { target: { value: '2' } })

    fireEvent.change(screen.getByLabelText(/Reply text/), {
      target: { value: 'a'.repeat(21) },
    })
    expect(screen.getByText('Reply text must be at most 20 characters.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/Reply text/), { target: { value: 'Looks good' } })
    fireEvent.click(screen.getByLabelText(/Also notify/))
    fireEvent.change(screen.getByLabelText(/Mode/), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(h.answer).toHaveBeenCalledWith('el-1', 'accept', {
        confirm: false,
        note: 'Looks good',
        visibility: 'mentioned',
        mode: 'short',
        count: 2,
        notify: true,
      }),
    )
  })

  it('sends decline and cancel without content', async () => {
    const h = stub({
      state: 'connected',
      pending: [item({ id: 'el-d' }), item({ id: 'el-c' })],
      resolved: [],
    })
    renderDock()
    await screen.findAllByText('Scout is waiting for confirmation')

    const cardD = document.querySelector<HTMLElement>('[data-elicitation-id="el-d"]')
    const cardC = document.querySelector<HTMLElement>('[data-elicitation-id="el-c"]')
    if (!cardD || !cardC) throw new Error('missing cards')
    fireEvent.click(within(cardD).getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(h.answer).toHaveBeenCalledWith('el-d', 'decline', undefined))

    fireEvent.click(within(cardC).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(h.answer).toHaveBeenCalledWith('el-c', 'cancel', undefined))
    expect(h.answer).toHaveBeenCalledTimes(2)
  })

  it('shows a sending state and then a disabled resolved card', async () => {
    let finish: (result: ElicitationAnswerResult) => void = () => undefined
    const h = stub(
      {
        state: 'connected',
        pending: [item({ requestedSchema: { type: 'object', properties: {} } })],
        resolved: [],
      },
      () =>
        new Promise<ElicitationAnswerResult>((resolve) => {
          finish = resolve
        }),
    )
    renderDock()
    await screen.findByText('Scout is waiting for confirmation')

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Sending…')
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)

    await act(async () => {
      finish({ ok: true })
      await Promise.resolve()
    })
    expect(await screen.findByText('Accepted')).toBeTruthy()
    for (const button of screen.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }
    expect(h.answer).toHaveBeenCalledTimes(1)
  })

  it('shows resolved states from the snapshot and already-answered from a conflict', async () => {
    stub({
      state: 'connected',
      pending: [],
      resolved: [
        item({ id: 'el-r', state: 'declined', decidedBy: 'other-device', decidedAtMs: Date.now() }),
        item({ id: 'el-x', state: 'expired', decidedAtMs: Date.now() - 1000 }),
      ],
    })
    const first = renderDock()
    expect(await screen.findByText('Declined')).toBeTruthy()
    expect(screen.getByText('Expired')).toBeTruthy()
    first.unmount()
    cleanup()
    vi.unstubAllGlobals()

    const h = stub(
      {
        state: 'connected',
        pending: [item({ requestedSchema: { type: 'object', properties: {} } })],
        resolved: [],
      },
      () => Promise.resolve({ ok: false, reason: 'already-resolved' }),
    )
    renderDock()
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }))
    expect(await screen.findByText('Already answered')).toBeTruthy()
    expect(h.answer).toHaveBeenCalledTimes(1)
  })

  it('shows the server message when accept answers are refused', async () => {
    stub(
      {
        state: 'connected',
        pending: [item({ requestedSchema: { type: 'object', properties: {} } })],
        resolved: [],
      },
      () =>
        Promise.resolve({
          ok: false,
          reason: 'invalid_params',
          message: 'mode is required',
        }),
    )
    renderDock()
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'mode is required')
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(false)
  })

  it('disables the card once the countdown reaches expiresAt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'))
    const now = Date.now()
    stub({
      state: 'connected',
      pending: [item({ expiresAtMs: now + 5_000 })],
      resolved: [],
    })
    renderDock()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByText('expires in 0:05')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })
    expect(screen.getByText('expired')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(true)
  })

  it('disables the actions and says it is offline while Classify Server is offline', async () => {
    stub({ state: 'offline', pending: [item()], resolved: [] })
    renderDock()
    expect(await screen.findByText('Classify Server is offline. Reconnecting…')).toBeTruthy()
    for (const name of ['Accept', 'Decline', 'Cancel']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true)
    }
  })

  it('shows a note for an unsupported schema and still allows decline and cancel', async () => {
    const h = stub({
      state: 'connected',
      pending: [
        item({
          requestedSchema: {
            type: 'object',
            properties: { tags: { type: 'array', items: { type: 'string' } } },
            required: ['tags'],
          },
        }),
      ],
      resolved: [],
    })
    renderDock()
    expect(
      await screen.findByText(
        'This form has fields Classify cannot show. Decline or cancel the request.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(h.answer).toHaveBeenCalledWith('el-1', 'cancel', undefined))
  })

  it('draws nothing and runs no clock with no request', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    try {
      stub({ state: 'connected', pending: [], resolved: [] })
      const { container } = renderDock()
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(container.firstChild).toBeNull()
      expect(setIntervalSpy).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
    }
  })
})
