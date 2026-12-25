import type { Todo, TodoSource, TodosApi } from '../../shared/todos'
import { isFake } from '../assistant/demoMode'

let fake: TodosApi | null = null

function localDate(): string {
  const now = new Date()
  return [
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}

function at(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString()
}

function seedTodos(date: string): Todo[] {
  const base = { date, doneAt: null }
  return [
    {
      ...base,
      id: 'fake-todo-1',
      text: 'Send the release notes to the team',
      done: false,
      source: 'brief',
      createdAt: at(300),
    },
    {
      ...base,
      id: 'fake-todo-2',
      text: 'Review the launch page copy',
      done: false,
      source: 'home',
      createdAt: at(250),
    },
    {
      ...base,
      id: 'fake-todo-3',
      text: 'Check the billing export totals for November and reconcile any missing line items',
      done: false,
      source: 'chat',
      createdAt: at(200),
    },
    {
      ...base,
      id: 'fake-todo-4',
      text: 'Ask the designer for the updated icon set',
      done: false,
      source: 'home',
      createdAt: at(150),
    },
    {
      ...base,
      id: 'fake-todo-5',
      text: 'Book the venue tour for next week',
      done: false,
      source: 'brief',
      createdAt: at(100),
    },
    {
      ...base,
      id: 'fake-todo-6',
      text: 'Draft the onboarding email',
      done: false,
      source: 'home',
      createdAt: at(50),
    },
    {
      ...base,
      id: 'fake-todo-7',
      text: 'Renew the domain',
      done: true,
      source: 'home',
      createdAt: at(400),
      doneAt: at(80),
    },
    {
      ...base,
      id: 'fake-todo-8',
      text: 'Archive last month’s invoices',
      done: true,
      source: 'chat',
      createdAt: at(420),
      doneAt: at(60),
    },
  ]
}

export function readFakeTodos(search: string): TodosApi | null {
  const params = new URLSearchParams(search)
  if (!isFake(params.get('fake'))) return null
  if (params.get('fakeTodos') !== 'ready') return null
  if (fake) return fake
  let todos = seedTodos(localDate())
  let nextId = 0
  fake = {
    async list(date) {
      return { date: date ?? localDate(), todos: todos.map((todo) => ({ ...todo })) }
    },
    async add(text, source?: TodoSource) {
      const day = localDate()
      const existing = todos.find((todo) => !todo.done && todo.date === day && todo.text === text)
      if (existing) return { ...existing }
      const item: Todo = {
        id: `fake-todo-new-${++nextId}`,
        date: day,
        text,
        done: false,
        source: source ?? 'home',
        createdAt: new Date().toISOString(),
        doneAt: null,
      }
      todos = [...todos, item]
      return { ...item }
    },
    async set(id, patch) {
      const current = todos.find((todo) => todo.id === id)
      if (!current) throw new Error('Todo not found')
      const done = patch.done ?? current.done
      const next: Todo = {
        ...current,
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        done,
        doneAt: done
          ? current.done && current.doneAt
            ? current.doneAt
            : new Date().toISOString()
          : null,
      }
      todos = todos.map((todo) => (todo.id === id ? next : todo))
      return { ...next }
    },
  }
  return fake
}
