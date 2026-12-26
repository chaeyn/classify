/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Message, Run } from '../../shared/assistant'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import { setCurrentLanguage } from '../../shared/i18n'
import type { QuickApi, QuickEvent } from '../../shared/quick'
import { QuickChatPane } from './QuickChatPane'
import { createFakeQuickApi, setQuickApi } from './quickClient'
import { UiProvider } from './ui'

const AGENT: Agent = {
  id: 'chief',
  name: 'Chief of Staff',
  emoji: '🧭',
  title: 'Coordinator',
  isDefault: true,
  status: 'idle',
  unread: 0,
  activity: null,
}

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

function renderPane(props?: Partial<Parameters<typeof QuickChatPane>[0]>) {
  const onClose = props?.onClose ?? vi.fn()
  const onContinued = props?.onContinued ?? vi.fn()
  return {
    onClose,
    onContinued,
    ...render(
      <UiProvider container={document.body}>
        <QuickChatPane agent={AGENT} onClose={onClose} onContinued={onContinued} {...props} />
      </UiProvider>,
    ),
  }
}

afterEach(() => {
  cleanup()
  setQuickApi(null)
  setCurrentLanguage('en')
  Reflect.deleteProperty(window, 'classify')
})

describe('QuickChatPane', () => {
  it('renders the empty pane with the memory notice and lets the user ask a question', async () => {
    setQuickApi(createFakeQuickApi('empty'))
    renderPane()

    expect(
      await screen.findByText('Quick chat does not change what Chief of Staff remembers.'),
    ).toBeTruthy()
    expect(screen.getByText('Ask Chief of Staff anything')).toBeTruthy()

    const clearButton = screen.getByRole('button', { name: 'Clear' })
    expect((clearButton as HTMLButtonElement).disabled).toBe(true)

    const input = screen.getByPlaceholderText('Ask Chief of Staff…')
    fireEvent.change(input, { target: { value: 'What is due Friday?' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText('What is due Friday?')).toBeTruthy()
    expect(await screen.findByText(/Nothing was saved to memory/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement).disabled).toBe(
      false,
    )
  })

  it('renders a short exchange, continues in main chat, and clears messages', async () => {
    const api = createFakeQuickApi('exchange')
    const continueSpy = vi.spyOn(api, 'continueInMain')
    const clearSpy = vi.spyOn(api, 'clear')
    setQuickApi(api)
    const onContinued = vi.fn()

    renderPane({ onContinued })

    expect(await screen.findByText('What is our deploy checklist for Friday?')).toBeTruthy()
    expect(screen.getByText('Read facts.md')).toBeTruthy()
    expect(screen.getByText(/smoke suite first/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Continue in main chat' }))
    await waitFor(() => expect(continueSpy).toHaveBeenCalledTimes(1))
    expect(continueSpy.mock.calls[0]?.[1]).toBe('quick-q-1')
    expect(onContinued).toHaveBeenCalledWith('chief')
    expect(await screen.findByRole('button', { name: 'Continued in main chat' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(clearSpy).toHaveBeenCalledWith('chief'))
    expect(await screen.findByText('Ask Chief of Staff anything')).toBeTruthy()
  })

  it('renders a refused write step and offers Continue in main chat', async () => {
    setQuickApi(createFakeQuickApi('refused'))
    renderPane()

    expect(await screen.findByText('Not allowed in Quick chat')).toBeTruthy()
    expect(
      screen.getByText('Quick chat is read-only. To change anything, continue in the main chat.'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue in main chat' })).toBeTruthy()
  })

  it('shows UpdateNeeded without calling quick.open when the server lacks the feature', async () => {
    connectedTo(['hello', 'app.version', 'bot.list'])
    const open = vi.fn()
    const api: QuickApi = {
      ...createFakeQuickApi('empty'),
      open,
    }
    setQuickApi(api)
    renderPane()

    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('shows UpdateNeeded when quick.open returns an outdated error', async () => {
    setQuickApi(createFakeQuickApi('outdated'))
    renderPane()

    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
  })

  it('renders Korean copy while keeping Worker in English', async () => {
    setCurrentLanguage('ko')
    setQuickApi(createFakeQuickApi('korean'))
    renderPane()

    expect(
      await screen.findByText('빠른 대화는 Chief of Staff의 기억을 바꾸지 않아요.'),
    ).toBeTruthy()
    expect(screen.getByText(/Worker 점검 항목/)).toBeTruthy()
    expect(screen.getByText(/실행 중인 Worker 상태/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '비우기' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '기본 대화에서 이어가기' })).toBeTruthy()
  })

  it('translates the fixed refused-write notice in Korean', async () => {
    setCurrentLanguage('ko')
    setQuickApi(createFakeQuickApi('refused'))
    renderPane()

    expect(await screen.findByText('빠른 대화에서는 쓸 수 없어요')).toBeTruthy()
    expect(
      screen.getByText('빠른 대화는 읽기 전용이에요. 내용을 바꾸려면 기본 대화에서 이어가세요.'),
    ).toBeTruthy()
  })

  it('clears an expired quick chat automatically and closes on Escape', async () => {
    const base = createFakeQuickApi('exchange')
    const clearSpy = vi.fn(base.clear)
    setQuickApi({
      ...base,
      open: async (bot) => {
        const result = await base.open(bot)
        if (!result.ok) return result
        return {
          ok: true,
          value: { ...result.value, expiresAt: '2020-01-01T00:00:00.000Z' },
        }
      },
      clear: clearSpy,
    })
    const onClose = vi.fn()
    renderPane({ onClose })

    await waitFor(() => expect(clearSpy).toHaveBeenCalledWith('chief'))

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stops a running quick chat turn on first Esc in its composer, keeps draft, avoids double-stop, and closes on next Esc', async () => {
    const listeners = new Set<(event: QuickEvent) => void>()
    const runningRun: Run = {
      runId: 'qrun-1',
      sessionKey: 'quick:chief',
      agentId: 'chief',
      state: 'running',
      startedAt: 1000,
      endedAt: null,
      draft: 'Checking notes…',
      progress: null,
      steps: [],
      error: null,
    }
    const base = createFakeQuickApi('exchange')
    const stopSpy = vi.fn(async () => ({ ok: true as const, value: undefined }))
    const sendSpy = vi.fn(base.send)
    setQuickApi({
      ...base,
      open: async () => ({
        ok: true,
        value: {
          bot: 'chief',
          conversation: 'quick:chief',
          expiresAt: '2099-01-01T00:00:00.000Z',
          messages: [],
          run: runningRun,
        },
      }),
      send: sendSpy,
      stop: stopSpy,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    const onClose = vi.fn()
    renderPane({ onClose })

    const stopButton = await screen.findByRole<HTMLButtonElement>('button', { name: 'Stop (Esc)' })
    expect(stopButton.disabled).toBe(false)

    const input = screen.getByPlaceholderText<HTMLTextAreaElement>('Ask Chief of Staff…')
    input.focus()
    fireEvent.change(input, { target: { value: 'Keep this draft' } })

    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(stopSpy).toHaveBeenCalledTimes(1))
    expect(stopSpy).toHaveBeenCalledWith('quick:chief')
    expect(onClose).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(input.value).toBe('Keep this draft')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stopping…' }).disabled).toBe(true)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    for (const listener of listeners) {
      listener({
        type: 'run',
        conversation: 'quick:chief',
        run: { ...runningRun, state: 'aborted', endedAt: 2000 },
      })
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stopping…' })).toBeNull())

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores Esc during Korean IME composition and localizes the quick chat stop label', async () => {
    setCurrentLanguage('ko')
    const base = createFakeQuickApi('korean')
    const stopSpy = vi.fn(async () => ({ ok: true as const, value: undefined }))
    setQuickApi({
      ...base,
      open: async () => ({
        ok: true,
        value: {
          bot: 'chief',
          conversation: 'quick:chief',
          expiresAt: '2099-01-01T00:00:00.000Z',
          messages: [],
          run: {
            runId: 'qrun-ko',
            sessionKey: 'quick:chief',
            agentId: 'chief',
            state: 'running',
            startedAt: 1000,
            endedAt: null,
            draft: '',
            progress: null,
            steps: [],
            error: null,
          },
        },
      }),
      stop: stopSpy,
    })
    const onClose = vi.fn()
    renderPane({ onClose })

    expect(await screen.findByRole('button', { name: '중지 (Esc)' })).toBeTruthy()
    const input = screen.getByPlaceholderText<HTMLTextAreaElement>('Chief of Staff에게 물어보기…')
    input.focus()

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(stopSpy).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('QuickChatPane direct visibility', () => {
  it('hides bot-to-bot and background rows while keeping person-facing rows', async () => {
    const row = (
      id: string,
      role: Message['role'],
      text: string,
      extra: Partial<Message> = {},
    ) => ({
      id,
      role,
      text,
      timestamp: 1_000,
      attachments: [],
      error: false,
      tool: null,
      ...extra,
    })
    const api: QuickApi = {
      open: async (bot) => ({
        ok: true,
        value: {
          bot,
          conversation: 'conv-1',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          messages: [
            row('u1', 'user', 'Hello'),
            row('bg-step', 'tool', 'Background step', {
              tool: {
                tool: 'read',
                title: 'Read notes',
                input: '{}',
                output: 'ok',
                status: 'done',
              },
              workTurn: {
                id: 'bg-turn',
                state: 'done',
                startedAt: 1_000,
                endedAt: 1_100,
                background: true,
              },
            }),
            row('bg-answer', 'assistant', 'Hidden background answer', { serverTurnId: 'bg-turn' }),
            row('bot-note', 'user', 'Private bot note', {
              provenance: {
                kind: 'inter_session',
                sourceTool: 'bot.message',
                sourceSessionKey: 'agent:research:main',
              },
            }),
            row('for-user', 'user', 'For the user handoff', {
              forUser: true,
              handoffInbound: true,
              from: 'lead',
              to: 'chief',
              provenance: {
                kind: 'inter_session',
                sourceTool: 'bot.message',
                sourceSessionKey: 'agent:lead:main',
              },
            }),
            row('visible', 'assistant', 'Visible reply', { serverTurnId: 'turn-1' }),
          ],
          run: null,
        },
      }),
      send: async () => ({ ok: false, code: 'failed', error: 'unused' }),
      stop: async () => ({ ok: false, code: 'failed', error: 'unused' }),
      retry: async () => ({ ok: false, code: 'failed', error: 'unused' }),
      clear: async () => ({ ok: true, value: undefined }),
      continueInMain: async () => ({ ok: false, code: 'failed', error: 'unused' }),
      subscribe: () => () => undefined,
    }
    setQuickApi(api)
    renderPane()
    expect(await screen.findByText('Hello')).toBeTruthy()
    expect(screen.getByText('Visible reply')).toBeTruthy()
    expect(screen.getByText('For the user handoff')).toBeTruthy()
    expect(screen.queryByText('Hidden background answer')).toBeNull()
    expect(screen.queryByText('Private bot note')).toBeNull()
    expect(screen.queryByText('Background step')).toBeNull()
  })
})
