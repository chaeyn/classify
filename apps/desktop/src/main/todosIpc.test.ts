import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { TODOS_CHANNELS } from '../shared/todos'
import { registerTodosIpc } from './todosIpc'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

function setup() {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const webContents = { id: 1 }
  const list = vi.fn(async (date: string | undefined) => ({
    date: date ?? '2026-12-25',
    todos: [],
  }))
  const add = vi.fn(async (input: { text: string; source?: string }) => ({
    id: 'todo-1',
    date: '2026-12-25',
    text: input.text,
    done: false,
    source: input.source ?? 'home',
    createdAt: '2026-12-25T00:00:00.000Z',
    doneAt: null,
  }))
  const set = vi.fn(async (input: { id: string; done?: boolean }) => ({
    id: input.id,
    date: '2026-12-25',
    text: 'Task',
    done: input.done ?? false,
    source: 'home',
    createdAt: '2026-12-25T00:00:00.000Z',
    doneAt: input.done ? '2026-12-25T01:00:00.000Z' : null,
  }))
  const stop = registerTodosIpc({
    ipc,
    getWindow: () => ({ isDestroyed: () => false, webContents }),
    list,
    add,
    set,
  })
  const invoke = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)?.({ sender: webContents }, ...args)
  return { stop, invoke, list, add, set, handlers }
}

describe('todos ipc', () => {
  it('lists today or a chosen date and adds items', async () => {
    const t = setup()
    expect(await t.invoke(TODOS_CHANNELS.list)).toEqual({ date: '2026-12-25', todos: [] })
    await t.invoke(TODOS_CHANNELS.list, '2026-12-24')
    expect(t.list).toHaveBeenLastCalledWith('2026-12-24')
    expect(await t.invoke(TODOS_CHANNELS.add, 'Buy milk', 'home')).toMatchObject({
      text: 'Buy milk',
      source: 'home',
    })
    await t.invoke(TODOS_CHANNELS.add, 'Call home')
    expect(t.add).toHaveBeenLastCalledWith({ text: 'Call home' })
  })

  it('forwards todo.set patches and rejects invalid input or senders', async () => {
    const t = setup()
    await t.invoke(TODOS_CHANNELS.set, 'todo-1', { done: true })
    expect(t.set).toHaveBeenLastCalledWith({ id: 'todo-1', done: true })
    expect(() => t.invoke(TODOS_CHANNELS.add, '', 'home')).toThrow('Invalid todo text')
    expect(() => t.invoke(TODOS_CHANNELS.add, 'Task', 'nope')).toThrow('Invalid todo source')
    expect(() => t.invoke(TODOS_CHANNELS.set, 'todo-1', { done: 'yes' })).toThrow(
      'Invalid todo update',
    )
    expect(() => t.invoke(TODOS_CHANNELS.list, 'today')).toThrow('Invalid todo date')
    const handler = t.handlers.get(TODOS_CHANNELS.list)
    expect(() => handler?.({ sender: { getType: () => 'webview' } })).toThrow(
      'Todos are not available',
    )
    t.stop()
    expect(t.handlers.size).toBe(0)
  })
})
