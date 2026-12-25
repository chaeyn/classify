import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { TODOS_MAX_TEXT, type Todo } from '../../shared/todos'
import { Icon } from '../assistant/icons'
import { useT, type T } from '../i18n'
import { sortTodos } from './model'
import type { HomeTodos } from './useHomeTodos'

const VISIBLE_LIMIT = 5

function sourceLabel(t: T, source: Todo['source']): string | null {
  if (source === 'brief') return t('home.todos.sourceBrief')
  if (source === 'chat') return t('home.todos.sourceChat')
  return null
}

export function TodosCard({ todos }: { readonly todos: HomeTodos }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (adding) input.current?.focus()
  }, [adding])

  const sorted = sortTodos(todos.todos)
  const done = sorted.filter((todo) => todo.done).length
  const total = sorted.length
  const shown = expanded ? sorted : sorted.slice(0, VISIBLE_LIMIT)
  const remaining = total - VISIBLE_LIMIT

  const closeAdd = () => {
    setAdding(false)
    setDraft('')
  }

  const submitAdd = async () => {
    const text = draft.trim()
    if (!text || !todos.connected) return
    const saved = await todos.add(text)
    if (saved) setDraft('')
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitAdd()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeAdd()
    }
  }

  if (todos.status === 'unavailable') {
    return (
      <section className="home-card home-card-todos" aria-label={t('home.todos.title')}>
        <header className="home-card-head">
          <h3 className="home-card-title">
            <Icon name="listTodo" size={14} />
            {t('home.todos.title')}
          </h3>
        </header>
        <div className="home-preparing">
          <span className="home-preparing-title">{t('home.todos.preparingTitle')}</span>
          <span className="home-preparing-body">{t('home.todos.preparingBody')}</span>
        </div>
      </section>
    )
  }

  return (
    <section className="home-card home-card-todos" aria-label={t('home.todos.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="listTodo" size={14} />
          {t('home.todos.title')}
        </h3>
        <span className="home-count-badge" aria-label={`${done} / ${total}`}>
          {done} / {total}
        </span>
      </header>
      <p className="home-card-meta">{t('home.todos.sources')}</p>

      {todos.status === 'failed' ? (
        <div className="home-preparing">
          <span className="home-preparing-body">{t('home.todos.loadFailed')}</span>
          <button type="button" className="home-link-button" onClick={todos.reload}>
            {t('home.hero.retry')}
          </button>
        </div>
      ) : (
        <>
          {todos.notice && (
            <p className="home-card-notice" role="status">
              {todos.notice}
            </p>
          )}
          <ul className="home-todo-list">
            {shown.map((todo) => {
              const label = sourceLabel(t, todo.source)
              return (
                <li key={todo.id} className="home-todo-row" data-done={todo.done || undefined}>
                  <label className="home-todo-check">
                    <input
                      type="checkbox"
                      checked={todo.done}
                      disabled={!todos.connected}
                      aria-label={todo.text}
                      onChange={() => void todos.toggle(todo)}
                    />
                  </label>
                  <span className="home-todo-text" title={todo.text}>
                    {todo.text}
                  </span>
                  {label && <span className="home-todo-source">{label}</span>}
                </li>
              )
            })}
          </ul>
          {remaining > 0 && (
            <button
              type="button"
              className="home-link-button home-todo-more"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t('home.todos.collapse') : t('home.todos.showMore', { count: remaining })}
            </button>
          )}
          {adding ? (
            <input
              ref={input}
              type="text"
              className="home-todo-input"
              value={draft}
              maxLength={TODOS_MAX_TEXT}
              disabled={!todos.connected}
              placeholder={t('home.todos.addPlaceholder')}
              aria-label={t('home.todos.addPlaceholder')}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onInputKeyDown}
              onBlur={() => {
                if (!draft.trim()) closeAdd()
              }}
            />
          ) : (
            <button
              type="button"
              className="home-todo-add"
              disabled={!todos.connected}
              onClick={() => setAdding(true)}
            >
              <Icon name="plus" size={12} />
              {t('home.todos.add')}
            </button>
          )}
          {!todos.connected && <p className="home-card-notice">{t('home.todos.offline')}</p>}
          <p className="home-card-note">{t('home.todos.hint')}</p>
        </>
      )}
    </section>
  )
}
