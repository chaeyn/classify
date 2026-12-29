import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { MODEL_METADATA_FEATURE } from '@chaeyn/classify-protocol'
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import {
  modelPickerRows,
  filterModelOptions,
  normalizeModelSearch,
  type ModelPickerScope,
  type ModelPickerScopeChoice,
} from '../../shared/model-picker'
import {
  DEFAULT_CHOICE,
  thinkingLabel,
  type Choice,
  type ModelOption,
} from '../../shared/session-settings'
import { formatDateTime, formatNumber, t, useT } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import type { MenuStatus } from './useChatControls'
import './model-menu.css'

export function modelEffortLabel(level: string): string {
  return level === 'max' ? t('composer.ultraClassify') : thinkingLabel(level)
}

type ModelPickerCurrent = {
  name: string
  effort: string
  effortId?: string
  provider?: string
  account?: string
  accountIdentity?: string
}

type ModelPickerFollow = {
  label: string
  detail?: string
  onPick(): void
}

type ModelPickerEffort = {
  levels: readonly Choice[]
  value: string | null
  onPick(level: string | null): void
  keepOpen?: boolean
}

export type ModelPinAccount = {
  ref: string
  name: string
  unavailable: string | null
}

type ModelPickerPinAccount = {
  label: string
  ariaLabel(model: ModelOption): string
  accountsFor(model: ModelOption): readonly ModelPinAccount[]
  onPick(ref: string): void
}

type ModelPickerProps<Value extends string = string> = {
  models: readonly ModelOption[]
  current?: ModelPickerCurrent
  showCurrent?: boolean
  selectedRef: string | null
  follow?: ModelPickerFollow
  effort?: ModelPickerEffort
  pinAccount?: ModelPickerPinAccount
  scope?: ModelPickerScope<Value>
  status?: MenuStatus | null
  checkingAgain?: boolean
  saving?: boolean
  onPickModel(ref: string): void
  onCheckAgain?: () => void
  onOpenSettings?: () => void
  trigger: ReactElement
  open?: boolean
  onOpenChange?(open: boolean): void
  align?: 'start' | 'end' | 'center'
  side?: 'top' | 'bottom' | 'left' | 'right'
}

export function modelIdOf(ref: string): string {
  const slash = ref.indexOf('/')
  return slash >= 0 ? ref.slice(slash + 1) : ref
}

export type ModelChip = { text: string; title?: string }

export function modelChips(model: ModelOption, translate: ReturnType<typeof useT>): ModelChip[] {
  const chips: ModelChip[] = []
  if (typeof model.contextWindow === 'number' && model.contextWindow > 0) {
    chips.push({
      text: translate('composer.metaContext', {
        tokens: formatNumber(model.contextWindow, {
          notation: 'compact',
          maximumFractionDigits: 1,
        }),
      }),
      title: translate('composer.metaContextHint'),
    })
  }
  if (model.images === true) chips.push({ text: translate('composer.metaImages') })
  if (model.tools === true) chips.push({ text: translate('composer.metaTools') })
  if (model.pricing !== undefined && model.pricing !== null) {
    if (model.pricing.input === 0 && model.pricing.output === 0) {
      chips.push({ text: translate('composer.metaPriceFree') })
    } else {
      const currency = {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      } as const
      chips.push({
        text: translate('composer.metaPrice', {
          input: formatNumber(model.pricing.input, currency),
          output: formatNumber(model.pricing.output, currency),
        }),
        title: translate('composer.metaPriceHint'),
      })
    }
  }
  if (model.family !== undefined && model.family.trim() !== '') {
    chips.push({ text: model.family })
  }
  if (model.releasedAt !== undefined) {
    const released = Date.parse(model.releasedAt)
    if (Number.isFinite(released)) {
      chips.push({
        text: translate('composer.metaReleased', {
          date: formatDateTime(released, { year: 'numeric', month: 'short' }),
        }),
      })
    }
  }
  return chips
}

function ModelChoiceRow({
  model,
  saving,
  metadataReady,
}: {
  model: ModelOption
  saving: boolean
  metadataReady: boolean
}) {
  const t = useT()
  const label = model.group ? (model.short ?? model.name) : model.name
  const badges = [
    ...(metadataReady && model.isNew ? [t('composer.newBadge')] : []),
    ...(model.status === 'legacy' ? [t('composer.legacyBadge')] : []),
  ]
  const badgeText = badges.join(', ')
  const ariaLabel = model.group
    ? badgeText
      ? `${label}, ${badgeText}, ${model.group}`
      : `${label}, ${model.group}`
    : badgeText
      ? `${label}, ${badgeText}`
      : undefined
  const chips = metadataReady ? modelChips(model, t) : []
  const description = metadataReady && model.description ? model.description : null
  const detail = model.unavailable ?? description
  return (
    <DropdownMenu.RadioItem
      value={model.ref}
      className="menu-item choice-item"
      disabled={Boolean(model.unavailable) || saving}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
    >
      <span className="choice-text">
        <span className="model-choice-line">
          {model.provider && <ProviderMark id={providerMarkId(model.provider)} size={14} />}
          <span className="menu-item-title" title={modelIdOf(model.ref)}>
            {label}
          </span>
          {metadataReady && model.isNew && (
            <span className="model-new-badge">{t('composer.newBadge')}</span>
          )}
          {model.status === 'legacy' && (
            <span className="model-legacy-badge">{t('composer.legacyBadge')}</span>
          )}
        </span>
        {chips.length > 0 && (
          <span className="model-meta">
            {chips.map((chip, index) => (
              <span
                className="model-meta-chip"
                key={`${index}-${chip.text}`}
                {...(chip.title ? { title: chip.title } : {})}
              >
                {chip.text}
              </span>
            ))}
          </span>
        )}
        {detail && <span className="choice-detail">{detail}</span>}
      </span>
      <DropdownMenu.ItemIndicator className="choice-check">
        <Icon name="check" size={14} />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  )
}

export function ModelPicker<Value extends string = string>({
  models,
  current,
  showCurrent = true,
  selectedRef,
  follow,
  effort,
  pinAccount,
  scope,
  status = null,
  checkingAgain = false,
  saving = false,
  onPickModel,
  onCheckAgain,
  onOpenSettings,
  trigger,
  open,
  onOpenChange,
  align = 'start',
  side = 'bottom',
}: ModelPickerProps<Value>) {
  const t = useT()
  const container = usePortalContainer()
  const metadataReady = useServerFeature(MODEL_METADATA_FEATURE).kind === 'ready'
  const id = useId()
  const effortLabelId = `${id}-effort`
  const scopeLabelId = `${id}-scope`
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set())
  const searchRef = useRef<HTMLInputElement>(null)
  const openState = open ?? uncontrolledOpen

  useEffect(() => {
    if (openState) searchRef.current?.focus()
  }, [openState])

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setQuery('')
      setOpenGroups(new Set())
    }
    if (open === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  const normalizedQuery = normalizeModelSearch(query)
  const searching = normalizedQuery !== ''
  const matches = searching ? filterModelOptions(models, query) : models
  const rows = modelPickerRows(models, { query, selected: selectedRef, openGroups })
  const groupProviders = new Map<string, string>()
  for (const model of models) {
    if (model.group && model.provider) groupProviders.set(model.group, model.provider)
  }
  const scopeOptions: readonly ModelPickerScopeChoice<Value>[] = scope?.options ?? []
  const scopeIndex = Math.max(
    0,
    scopeOptions.findIndex((option) => option.value === scope?.value),
  )

  const focusMenuItem = (event: ReactKeyboardEvent<HTMLInputElement>, last: boolean) => {
    const menu = event.currentTarget.closest('[role="menu"]')
    if (!menu) return
    const root = searching ? (menu.querySelector('.model-picker-choices') ?? menu) : menu
    const items = [
      ...root.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]'),
    ]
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

  const groupRows: ReactNode[] = []
  let lastGroup: string | undefined
  for (const row of rows) {
    const group = row.kind === 'older' ? row.group : (row.model.group ?? '')
    if (group !== lastGroup) {
      lastGroup = group
      if (group) {
        const provider = groupProviders.get(group)
        groupRows.push(
          <DropdownMenu.Label
            key={`group:${group}`}
            className="menu-group-label model-group-heading"
          >
            {provider && <ProviderMark id={providerMarkId(provider)} size={12} />}
            {group}
          </DropdownMenu.Label>,
        )
      }
    }
    if (row.kind === 'older') {
      const open = row.open
      groupRows.push(
        <DropdownMenu.Item
          key={`older:${row.group}`}
          className="menu-item model-older"
          aria-expanded={open}
          onSelect={(event) => {
            event.preventDefault()
            setOpenGroups((current) => {
              const next = new Set(current)
              if (next.has(row.group)) next.delete(row.group)
              else next.add(row.group)
              return next
            })
          }}
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
          <span className="menu-item-title">{t('composer.olderModels')}</span>
        </DropdownMenu.Item>,
      )
      continue
    }
    const accounts = pinAccount?.accountsFor(row.model) ?? []
    if (accounts.length > 0 && pinAccount) {
      groupRows.push(
        <div className="model-choice-row" key={row.model.ref}>
          <ModelChoiceRow model={row.model} saving={saving} metadataReady={metadataReady} />
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
              className="model-pin-trigger"
              aria-label={pinAccount.ariaLabel(row.model)}
              title={pinAccount.label}
              disabled={saving}
            >
              <Icon name="pin" size={12} />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal container={container}>
              <DropdownMenu.SubContent
                className="menu model-pin-menu"
                sideOffset={4}
                collisionPadding={8}
              >
                <DropdownMenu.Label className="menu-group-label">
                  {row.model.name}
                </DropdownMenu.Label>
                {accounts.map((account) => (
                  <DropdownMenu.Item
                    key={account.ref}
                    className="menu-item choice-item"
                    disabled={Boolean(account.unavailable) || saving}
                    onSelect={() => pinAccount.onPick(account.ref)}
                  >
                    <span className="choice-text">
                      <span className="menu-item-title">{account.name}</span>
                      {account.unavailable && (
                        <span className="choice-detail">{account.unavailable}</span>
                      )}
                    </span>
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>
        </div>,
      )
    } else {
      groupRows.push(
        <ModelChoiceRow
          key={row.model.ref}
          model={row.model}
          saving={saving}
          metadataReady={metadataReady}
        />,
      )
    }
  }

  return (
    <DropdownMenu.Root {...(open === undefined ? {} : { open })} onOpenChange={handleOpenChange}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className="menu model-picker-menu composer-model-menu"
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={t('composer.modelAndEffort')}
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
            {showCurrent && current && (
              <DropdownMenu.Item className="menu-item choice-item model-picker-current">
                {current.provider && (
                  <ProviderMark id={providerMarkId(current.provider)} size={14} />
                )}
                <span className="choice-text">
                  <span className="model-choice-line">
                    <span className="menu-item-title">{current.name}</span>
                    <span className="composer-model-effort" data-effort={current.effortId}>
                      {current.effort}
                    </span>
                  </span>
                </span>
                <Icon name="check" size={14} />
              </DropdownMenu.Item>
            )}
            {follow && (
              <DropdownMenu.Item
                className="menu-item choice-item model-picker-follow"
                onSelect={() => follow.onPick()}
              >
                <span className="choice-text">
                  <span className="menu-item-title">{follow.label}</span>
                  {follow.detail && <span className="choice-detail">{follow.detail}</span>}
                </span>
              </DropdownMenu.Item>
            )}
            {(showCurrent || follow) && rows.length > 0 && (
              <DropdownMenu.Separator className="menu-separator" />
            )}
            {searching && matches.length === 0 ? (
              <p className="model-picker-empty">
                {t('composer.noMatchingModels', { query: query.trim() })}
              </p>
            ) : (
              <DropdownMenu.RadioGroup
                className="model-picker-choices composer-model-choices"
                value={selectedRef ?? ''}
                onValueChange={(ref) => onPickModel(ref)}
              >
                {groupRows}
              </DropdownMenu.RadioGroup>
            )}
          </div>
          {effort && (
            <div className="model-picker-effort">
              <DropdownMenu.Label id={effortLabelId} className="menu-group-label">
                {t('composer.effort')}
              </DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                aria-labelledby={effortLabelId}
                className="model-picker-effort-choices composer-effort-choices"
                value={effort.value ?? DEFAULT_CHOICE}
                onValueChange={(level) => effort.onPick(level === DEFAULT_CHOICE ? null : level)}
              >
                <DropdownMenu.RadioItem
                  value={DEFAULT_CHOICE}
                  className="menu-item choice-item model-picker-effort-pill"
                  title={t('composer.default')}
                  disabled={saving}
                  onSelect={effort.keepOpen ? (event) => event.preventDefault() : undefined}
                >
                  <span className="choice-text">
                    <span className="menu-item-title">{t('composer.default')}</span>
                  </span>
                  <DropdownMenu.ItemIndicator className="choice-check">
                    <Icon name="check" size={14} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
                {effort.levels.map((level) => (
                  <DropdownMenu.RadioItem
                    key={level.id}
                    value={level.id}
                    data-effort={level.id}
                    className="menu-item choice-item model-picker-effort-pill"
                    disabled={saving}
                    onSelect={effort.keepOpen ? (event) => event.preventDefault() : undefined}
                  >
                    <span className="choice-text">
                      <span className="menu-item-title">{modelEffortLabel(level.id)}</span>
                    </span>
                    <DropdownMenu.ItemIndicator className="choice-check">
                      <Icon name="check" size={14} />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </div>
          )}
          {scope && scopeOptions.length > 0 && (
            <div className="model-picker-scope-band">
              <DropdownMenu.Label id={scopeLabelId} className="menu-group-label">
                {t('composer.scope')}
              </DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                aria-labelledby={scopeLabelId}
                className="model-picker-scope-pills"
                style={
                  {
                    '--pill-index': scopeIndex,
                    '--pill-count': scopeOptions.length,
                  } as CSSProperties
                }
                value={scope.value}
                onValueChange={(value) => scope.onPick(value as Value)}
              >
                <span className="model-picker-scope-thumb" aria-hidden="true" />
                {scopeOptions.map((option) => (
                  <DropdownMenu.RadioItem
                    key={option.value}
                    value={option.value}
                    className="model-picker-scope-pill"
                    data-scope-pill={option.value}
                    title={option.title}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {option.label}
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </div>
          )}
          {checkingAgain && (
            <DropdownMenu.Label className="menu-status model-picker-checking" role="status">
              {t('composer.checkingModels')}
            </DropdownMenu.Label>
          )}
          {status && (
            <>
              <DropdownMenu.Separator className="menu-separator" />
              <DropdownMenu.Label className="menu-status" data-tone={status.tone} role="status">
                {status.text}
              </DropdownMenu.Label>
              {status.onRetry && (
                <DropdownMenu.Item className="menu-item" onSelect={status.onRetry}>
                  <Icon name="retry" size={14} />
                  <span className="menu-item-title">{t('common.retry')}</span>
                </DropdownMenu.Item>
              )}
            </>
          )}
          {(onCheckAgain || onOpenSettings) && (
            <>
              <DropdownMenu.Separator className="menu-separator model-picker-footer-separator" />
              {onCheckAgain && (
                <DropdownMenu.Item
                  className="menu-item model-picker-check"
                  disabled={checkingAgain || saving}
                  onSelect={(event) => {
                    event.preventDefault()
                    onCheckAgain()
                  }}
                >
                  <Icon name="refresh" size={14} />
                  <span className="menu-item-title">{t('composer.checkAgain')}</span>
                </DropdownMenu.Item>
              )}
              {onOpenSettings && (
                <DropdownMenu.Item
                  className="menu-item model-picker-settings"
                  onSelect={() => onOpenSettings()}
                >
                  <Icon name="settings" size={14} />
                  <span className="menu-item-title">{t('composer.openModelSettings')}</span>
                </DropdownMenu.Item>
              )}
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
