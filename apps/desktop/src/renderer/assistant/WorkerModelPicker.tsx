import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import type { WorkerModelOption } from '../../shared/jobs'
import { normalizeModelSearch } from '../../shared/model-picker'
import { useT } from '../i18n'
import { Icon } from './icons'
import './model-menu.css'

function matchesField(field: string, normalized: string): boolean {
  const value = normalizeModelSearch(field)
  const tight = normalized.replace(/ /g, '')
  return value.includes(normalized) || value.replace(/ /g, '').includes(tight)
}

function modelName(model: WorkerModelOption): string {
  return model.label ?? model.id
}

export function WorkerModelPicker({
  labelId,
  models,
  value,
  placeholder,
  disabled,
  onPick,
}: {
  labelId: string
  models: readonly WorkerModelOption[]
  value: string | null
  placeholder: string
  disabled: boolean
  onPick(id: string): void
}) {
  const t = useT()
  const id = useId()
  const valueId = `${id}-value`
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const current = models.find((model) => model.id === value) ?? null
  const currentName = current ? modelName(current) : placeholder

  useEffect(() => {
    if (open) searchRef.current?.focus()
  }, [open])

  const handleOpenChange = (next: boolean) => {
    if (next) setQuery('')
    setOpen(next)
  }

  const normalized = normalizeModelSearch(query)
  const searching = normalized !== ''
  const matches = searching
    ? models.filter(
        (model) => matchesField(modelName(model), normalized) || matchesField(model.id, normalized),
      )
    : models

  const focusMenuItem = (event: ReactKeyboardEvent<HTMLInputElement>, last: boolean) => {
    const menu = event.currentTarget.closest('[role="menu"]')
    if (!menu) return
    const root = searching ? (menu.querySelector('.model-picker-choices') ?? menu) : menu
    const items = [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    const enabled = items.filter(
      (item) =>
        item.getAttribute('data-disabled') === null &&
        item.getAttribute('aria-disabled') !== 'true',
    )
    const target = last ? enabled.at(-1) : enabled[0]
    target?.focus()
  }

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') return
    event.stopPropagation()
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    focusMenuItem(event, event.key === 'ArrowUp')
  }

  const rows: ReactNode[] = matches.map((model) => {
    const name = modelName(model)
    const ariaLabel = name === model.id ? name : `${name}, ${model.id}`
    return (
      <DropdownMenu.RadioItem
        key={model.id}
        value={model.id}
        className="menu-item choice-item"
        aria-label={ariaLabel}
        disabled={disabled}
      >
        <span className="choice-text">
          <span className="model-choice-line">
            <span className="menu-item-title" title={model.id}>
              {name}
            </span>
          </span>
          {name !== model.id ? <span className="choice-detail">{model.id}</span> : null}
        </span>
        <DropdownMenu.ItemIndicator className="choice-check">
          <Icon name="check" size={14} />
        </DropdownMenu.ItemIndicator>
      </DropdownMenu.RadioItem>
    )
  })

  return (
    <DropdownMenu.Root onOpenChange={handleOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="worker-start-input worker-start-model-trigger"
          disabled={disabled}
          aria-labelledby={`${labelId} ${valueId}`}
          {...(current ? { title: current.id } : {})}
        >
          <span id={valueId} className="worker-start-model-value">
            {currentName}
          </span>
          <Icon name="chevronDown" size={12} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        className="menu model-picker-menu composer-model-menu"
        data-tall={rows.length >= 6 ? '' : undefined}
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        aria-label={t('work.start.model')}
      >
        <div className="model-picker-search">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            type="search"
            className="model-picker-search-input"
            value={query}
            placeholder={t('composer.searchModels')}
            aria-label={t('composer.searchModels')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          {query !== '' && (
            <button
              type="button"
              className="model-picker-search-clear"
              aria-label={t('composer.clearSearch')}
              onClick={() => {
                setQuery('')
                searchRef.current?.focus()
              }}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          {searching && (
            <span role="status" className="sr-only">
              {matches.length > 0
                ? t('composer.modelsFound', { count: matches.length })
                : t('composer.noMatchingModels', { query: query.trim() })}
            </span>
          )}
        </div>
        <div className="model-picker-list">
          {searching && matches.length === 0 ? (
            <p className="model-picker-empty">
              {t('composer.noMatchingModels', { query: query.trim() })}
            </p>
          ) : (
            <DropdownMenu.RadioGroup
              className="model-picker-choices composer-model-choices"
              value={value ?? ''}
              onValueChange={onPick}
            >
              {rows}
            </DropdownMenu.RadioGroup>
          )}
        </div>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
