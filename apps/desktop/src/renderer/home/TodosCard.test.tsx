// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import type { Todo } from '../../shared/todos'
import { TodosCard } from './TodosCard'
import type { HomeTodos } from './useHomeTodos'

function todo(index: number, extra: Partial<Todo> = {}): Todo {
  return {
    id: `todo-${index}`,
    date: '2026-12-25',
    text: `Task ${index}`,
    done: false,
    source: 'brief',
    createdAt: new Date(2026, 11, 25, 9, index).toISOString(),
    doneAt: null,
    ...extra,
  }
}

function state(todos: readonly Todo[]): HomeTodos {
  return {
    status: 'ready',
    date: '2026-12-25',
    todos,
    notice: null,
    connected: true,
    toggle: vi.fn(async () => undefined),
    add: vi.fn(async () => true),
    reload: vi.fn(),
  }
}

beforeEach(() => setCurrentLanguage('en', ['en-US']))
afterEach(() => {
  cleanup()
  setCurrentLanguage('en', ['en-US'])
})

describe('TodosCard', () => {
  it('shows done over total, lists five by default, and expands the rest', () => {
    const todos = [
      ...Array.from({ length: 6 }, (_, index) => todo(index + 1)),
      todo(7, { done: true, doneAt: '2026-12-25T10:00:00.000Z' }),
    ]
    const { container } = render(<TodosCard todos={state(todos)} />)
    expect(container.querySelector('.home-count-badge')?.textContent).toBe('1 / 7')
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Show more (2)' }))
    expect(screen.getAllByRole('checkbox')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(screen.getAllByRole('checkbox')).toHaveLength(5)
  })

  it('shows the source label for brief and chat items only', () => {
    const todos = [
      todo(1, { source: 'brief' }),
      todo(2, { source: 'chat' }),
      todo(3, { source: 'home' }),
    ]
    render(<TodosCard todos={state(todos)} />)
    expect(screen.getByText('Brief')).toBeTruthy()
    expect(screen.getByText('Chat')).toBeTruthy()
    expect(document.querySelectorAll('.home-todo-source')).toHaveLength(2)
  })

  it('toggles a todo through the checkbox', () => {
    const todosState = state([todo(1)])
    render(<TodosCard todos={todosState} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Task 1' }))
    expect(todosState.toggle).toHaveBeenCalledWith(todosState.todos[0])
  })

  it('adds a todo inline and closes on empty blur or escape', async () => {
    const todosState = state([todo(1)])
    render(<TodosCard todos={todosState} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add todo' }))
    const input = screen.getByRole('textbox', { name: 'Add a todo for today' })
    fireEvent.change(input, { target: { value: 'Buy milk' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(() => Promise.resolve())
    expect(todosState.add).toHaveBeenCalledWith('Buy milk')
    expect(input.getAttribute('value')).toBe('')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Add todo' }))
    const nextInput = screen.getByRole('textbox')
    fireEvent.blur(nextInput)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('shows a preparing state when the server has no todo API', () => {
    render(<TodosCard todos={{ ...state([]), status: 'unavailable' }} />)
    expect(screen.getByText('Todos are not ready yet')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('disables edits while offline', () => {
    render(<TodosCard todos={{ ...state([todo(1)]), connected: false }} />)
    expect(screen.getByRole('button', { name: 'Add todo' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('checkbox').hasAttribute('disabled')).toBe(true)
  })
})
