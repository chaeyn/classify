import { useCallback, useEffect, useRef, useState } from 'react'
import { TODOS_MAX_TEXT, type Todo, type TodosApi } from '../../shared/todos'
import { t } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { readFakeTodos } from './fakeTodos'
import { sortTodos } from './model'

function homeTodosApi(): TodosApi | null {
  if (typeof window === 'undefined') return null
  const fake = readFakeTodos(window.location.search)
  if (fake) return fake
  return (window as { classify?: { todos?: TodosApi } }).classify?.todos ?? null
}

export function localDateString(date = new Date()): string {
  return [
    String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

type HomeTodosStatus = 'unavailable' | 'loading' | 'ready' | 'failed'

export type HomeTodos = {
  readonly status: HomeTodosStatus
  readonly date: string | null
  readonly todos: readonly Todo[]
  readonly notice: string | null
  readonly connected: boolean
  readonly toggle: (todo: Todo) => Promise<void>
  readonly add: (text: string) => Promise<boolean>
  readonly reload: () => void
}

export function useHomeTodos(connected: boolean, apiOverride?: TodosApi | null): HomeTodos {
  const feature = useServerFeature('todo.list')
  const api = apiOverride === undefined ? homeTodosApi() : apiOverride
  const available = api !== null && feature.kind !== 'missing'
  const [status, setStatus] = useState<HomeTodosStatus>(available ? 'loading' : 'unavailable')
  const [date, setDate] = useState<string | null>(null)
  const [todos, setTodos] = useState<readonly Todo[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const loaded = useRef(false)
  const tempIds = useRef(0)

  useEffect(() => {
    if (!available) return
    if (!connected) return
    let live = true
    if (!loaded.current) setStatus('loading')
    void api
      .list()
      .then((result) => {
        if (!live) return
        loaded.current = true
        setDate(result.date)
        setTodos(sortTodos(result.todos))
        setStatus('ready')
      })
      .catch(() => {
        if (!live) return
        if (loaded.current) setNotice(t('home.todos.loadFailed'))
        else setStatus('failed')
      })
    return () => {
      live = false
    }
  }, [api, available, connected, reloadToken])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const reload = useCallback(() => setReloadToken((value) => value + 1), [])

  const toggle = useCallback(
    async (todo: Todo) => {
      if (!api || !connected) return
      const done = !todo.done
      const doneAt = done ? new Date().toISOString() : null
      const optimistic: Todo = { ...todo, done, doneAt }
      setTodos((current) =>
        sortTodos(current.map((row) => (row.id === todo.id ? optimistic : row))),
      )
      try {
        const saved = await api.set(todo.id, { done })
        setTodos((current) => sortTodos(current.map((row) => (row.id === todo.id ? saved : row))))
      } catch {
        setTodos((current) => sortTodos(current.map((row) => (row.id === todo.id ? todo : row))))
        setNotice(t('home.todos.saveFailed'))
      }
    },
    [api, connected],
  )

  const add = useCallback(
    async (raw: string) => {
      const text = raw.trim().slice(0, TODOS_MAX_TEXT)
      if (!text || !api || !connected) return false
      const id = `local-${++tempIds.current}`
      const optimistic: Todo = {
        id,
        date: date ?? localDateString(),
        text,
        done: false,
        source: 'home',
        createdAt: new Date().toISOString(),
        doneAt: null,
      }
      setTodos((current) => sortTodos([...current, optimistic]))
      try {
        const saved = await api.add(text, 'home')
        setTodos((current) =>
          sortTodos([...current.filter((row) => row.id !== id && row.id !== saved.id), saved]),
        )
        if (date === null) setDate(saved.date)
        return true
      } catch {
        setTodos((current) => current.filter((row) => row.id !== id))
        setNotice(t('home.todos.saveFailed'))
        return false
      }
    },
    [api, connected, date],
  )

  return {
    status: available ? status : 'unavailable',
    date,
    todos,
    notice,
    connected,
    toggle,
    add,
    reload,
  }
}
