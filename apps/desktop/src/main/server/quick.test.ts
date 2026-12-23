import { FeatureMissingError, type EventFrame } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { QUICK_CHANNELS, type QuickEvent } from '../../shared/quick'
import { createQuickService, type QuickSource } from './quick'
import { registerQuickIpc } from './quick-ipc'

function makeSource(answer: (method: string, params: unknown) => unknown, connected = true) {
  const listeners = new Set<(frame: EventFrame) => void>()
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  const source: QuickSource = {
    isConnected: () => connected,
    call: call as unknown as QuickSource['call'],
    onEvent: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  const emit = (frame: EventFrame) => {
    for (const listener of listeners) listener(frame)
  }
  return { call, source, emit }
}

describe('Quick chat service', () => {
  it('opens a bot quick chat, reads its messages, and forwards live events', async () => {
    const expiresAt = '2026-01-03T09:00:00.000Z'
    const { call, source, emit } = makeSource((method) => {
      if (method === 'quick.open') {
        return {
          conversation: {
            id: 'q-conv-1',
            bot: 'chief',
            kind: 'quick',
            createdAt: '2026-01-02T09:00:00.000Z',
          },
          expiresAt,
        }
      }
      if (method === 'conversation.read') {
        return {
          messages: [
            {
              id: 'm-1',
              seq: 1,
              conversation: 'q-conv-1',
              turn: 't-1',
              kind: 'user',
              text: 'What is on the checklist?',
              attachments: [],
              createdAt: '2026-01-02T09:00:00.000Z',
            },
            {
              id: 'm-2',
              seq: 2,
              conversation: 'q-conv-1',
              turn: 't-1',
              kind: 'assistant',
              post: 'reply',
              text: 'Run smoke tests first.',
              attachments: [],
              createdAt: '2026-01-02T09:00:02.000Z',
            },
          ],
          turns: [],
          more: false,
          eventSeq: 2,
        }
      }
      return {}
    })

    const service = createQuickService(source, () => 'id-1')
    const events: QuickEvent[] = []
    service.subscribe((event) => events.push(event))

    const opened = await service.open('chief')
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.value.conversation).toBe('q-conv-1')
    expect(opened.value.expiresAt).toBe(expiresAt)
    expect(opened.value.messages).toHaveLength(2)
    expect(opened.value.messages[0]?.serverTurnId).toBe('t-1')
    expect(call).toHaveBeenCalledWith('quick.open', { bot: 'chief' })
    expect(call).toHaveBeenCalledWith('conversation.read', { conversation: 'q-conv-1' })

    emit({
      event: 'turn',
      seq: 3,
      data: {
        id: 't-2',
        conversation: 'q-conv-1',
        state: 'running',
        trigger: 'user',
        startedAt: '2026-01-02T09:01:00.000Z',
        endedAt: null,
        status: 'Thinking…',
        partial: null,
        attempts: [],
      },
    })
    emit({
      event: 'message.delta',
      seq: 4,
      data: {
        conversation: 'q-conv-1',
        turn: 't-2',
        message: 'm-3',
        text: 'Hello ',
      },
    })
    emit({
      event: 'message.delta',
      seq: 5,
      data: {
        conversation: 'q-conv-1',
        turn: 't-2',
        message: 'm-3',
        text: 'world',
      },
    })

    const runEvents = events.filter((event) => event.type === 'run')
    expect(runEvents.at(-1)).toMatchObject({
      type: 'run',
      conversation: 'q-conv-1',
      run: { runId: 't-2', state: 'running', draft: 'Hello world' },
    })

    service.stopService()
  })

  it('sends, stops, retries, continues in main chat, and clears', async () => {
    const { call, source } = makeSource((method) => {
      if (method === 'quick.open') {
        return {
          conversation: {
            id: 'q-conv-1',
            bot: 'chief',
            kind: 'quick',
            createdAt: '2026-01-02T09:00:00.000Z',
          },
          expiresAt: '2026-01-03T09:00:00.000Z',
        }
      }
      if (method === 'conversation.read') {
        return { messages: [], turns: [], more: false, eventSeq: 0 }
      }
      if (method === 'conversation.send') return { message: 'u-1', turn: 't-1' }
      if (method === 'conversation.retry') return { turn: 't-2' }
      if (method === 'quick.continue') return { message: 'main-1', turn: 'main-t-1' }
      return {}
    })

    let counter = 0
    const service = createQuickService(source, () => `key-${String(++counter)}`)
    const events: QuickEvent[] = []
    service.subscribe((event) => events.push(event))

    await service.open('chief')
    expect(await service.send('q-conv-1', 'Check status')).toEqual({
      ok: true,
      value: { message: 'u-1', turn: 't-1' },
    })
    expect(call).toHaveBeenCalledWith('conversation.send', {
      conversation: 'q-conv-1',
      id: 'key-1',
      text: 'Check status',
    })

    expect(await service.stop('q-conv-1')).toEqual({ ok: true, value: undefined })
    expect(call).toHaveBeenCalledWith('conversation.stop', {
      conversation: 'q-conv-1',
      key: 'key-2',
    })

    expect(await service.retry('q-conv-1', 't-1')).toEqual({ ok: true, value: { turn: 't-2' } })
    expect(call).toHaveBeenCalledWith('conversation.retry', {
      conversation: 'q-conv-1',
      turn: 't-1',
      key: 'key-3',
    })

    expect(await service.continueInMain('q-conv-1', 'u-1', 'cont-1')).toEqual({
      ok: true,
      value: { message: 'main-1', turn: 'main-t-1' },
    })
    expect(call).toHaveBeenCalledWith('quick.continue', {
      conversation: 'q-conv-1',
      message: 'u-1',
      id: 'cont-1',
    })

    expect(await service.clear('chief')).toEqual({ ok: true, value: undefined })
    expect(call).toHaveBeenCalledWith('quick.clear', { bot: 'chief' })
    expect(events).toContainEqual({ type: 'cleared', bot: 'chief', conversation: 'q-conv-1' })

    service.stopService()
  })

  it('reports offline without calling the server', async () => {
    const { call, source } = makeSource(() => ({}), false)
    const service = createQuickService(source)
    expect(await service.open('chief')).toMatchObject({ ok: false, code: 'offline' })
    expect(call).not.toHaveBeenCalled()
    service.stopService()
  })

  it('turns FeatureMissingError into an outdated result for quick.open, quick.clear, and quick.continue', async () => {
    const { source } = makeSource((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    const service = createQuickService(source)
    expect(await service.open('chief')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'quick.open' },
    })
    expect(await service.clear('chief')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'quick.clear' },
    })
    expect(await service.continueInMain('q-conv-1', 'u-1', 'cont-1')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'quick.continue' },
    })
    service.stopService()
  })

  it('validates IPC inputs and sender type', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel)
      },
    }
    const { source } = makeSource(() => ({}))
    const service = createQuickService(source)
    const stop = registerQuickIpc({ ipc: ipc as never, service, getWindow: () => null })

    const openHandler = handlers.get(QUICK_CHANNELS.open)
    expect(openHandler).toBeDefined()
    expect(openHandler?.({ sender: { getType: () => 'webview' } }, 'chief')).toMatchObject({
      ok: false,
      code: 'failed',
    })
    expect(openHandler?.({ sender: { getType: () => 'window' } }, '')).toMatchObject({
      ok: false,
      code: 'failed',
    })

    stop()
    expect(handlers.size).toBe(0)
    service.stopService()
  })
})
