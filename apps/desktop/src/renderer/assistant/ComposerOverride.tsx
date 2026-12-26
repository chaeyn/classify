import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Fragment, useState } from 'react'
import {
  compactModelName,
  MANIFEST_DEFAULT_CHAT,
  modelIdName,
  shownEffort,
  shownModelRef,
} from '../../shared/chat-default'
import { foldModelMenu, toggleGroup } from '../../shared/model-fold'
import {
  DEFAULT_CHOICE,
  modelName,
  thinkingLabel,
  thinkingLevelsFor,
  type Availability,
  type ModelOption,
} from '../../shared/session-settings'
import { t, useT } from '../i18n'
import { ComposerUsageRing } from './ComposerUsageRing'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import { Hint } from './ui'
import { modelListStatus, type ChatControlsModel, type Loaded } from './useChatControls'
import './composer-override.css'
import './model-menu.css'

const SCROLL_AFTER = 7

type Item = {
  id: string
  label: string
  detail?: string
  disabledReason?: string | null
  group?: string
  provider?: string
  tooltip?: string
  badge?: string
  older?: { group: string; open: boolean }
}

function modelIdOf(ref: string): string {
  const slash = ref.indexOf('/')
  return slash >= 0 ? ref.slice(slash + 1) : ref
}

function foldedModelItems(
  models: readonly ModelOption[],
  selected: string | null,
  openGroups: ReadonlySet<string>,
): Item[] {
  const groupProviders = new Map(
    models.filter((model) => model.provider).map((model) => [model.group ?? '', model.provider]),
  )
  const rows = foldModelMenu(
    models.map((option) => ({ ...option, id: option.ref })),
    new Set(selected ? [selected] : []),
    openGroups,
  )
  return rows.map((row) => {
    if (row.kind === 'older') {
      return {
        id: `older:${row.group}`,
        label: t('composer.olderModels'),
        ...(row.group ? { group: row.group } : {}),
        provider: groupProviders.get(row.group),
        older: { group: row.group, open: row.open },
      }
    }
    const option = row.model
    return {
      id: option.ref,
      label: option.group ? (option.short ?? option.name) : option.name,
      disabledReason: option.unavailable,
      tooltip: modelIdOf(option.ref),
      provider: option.provider,
      ...(option.isNew ? { badge: t('composer.newBadge') } : {}),
      ...(option.group ? { group: option.group } : {}),
    }
  })
}

function composerEffortLabel(effort: string): string {
  return effort === 'max' ? t('composer.ultraClassify') : thinkingLabel(effort)
}

function gateFor(loaded: Loaded, saving = t('common.saving')) {
  return (availability: Availability): Availability => {
    if (loaded.status === 'failed') return { ok: false, reason: loaded.error }
    if (!availability.ok) return availability
    if (loaded.status !== 'ready') return { ok: false, reason: t('composer.loadingSettings') }
    return loaded.saving ? { ok: false, reason: saving } : availability
  }
}

function MenuItem({ item, isEffort }: { item: Item; isEffort?: boolean }) {
  if (item.older) {
    return null
  }
  return (
    <DropdownMenu.RadioItem
      value={item.id}
      data-effort={isEffort ? item.id : undefined}
      className="menu-item choice-item"
      disabled={Boolean(item.disabledReason)}
      {...(item.group
        ? {
            'aria-label': item.badge
              ? `${item.label}, ${item.badge}, ${item.group}`
              : `${item.label}, ${item.group}`,
          }
        : item.badge
          ? { 'aria-label': `${item.label}, ${item.badge}` }
          : {})}
    >
      <span className="choice-text">
        <span className="model-choice-line">
          {item.provider && <ProviderMark id={providerMarkId(item.provider)} size={14} />}
          <span className="menu-item-title" {...(item.tooltip ? { title: item.tooltip } : {})}>
            {item.label}
          </span>
          {item.badge && <span className="model-new-badge">{item.badge}</span>}
        </span>
        {(item.disabledReason ?? item.detail) && (
          <span className="choice-detail">{item.disabledReason ?? item.detail}</span>
        )}
      </span>
      <DropdownMenu.ItemIndicator className="choice-check">
        <Icon name="check" size={14} />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  )
}

export function ComposerOverride({
  model,
  menuOpen,
  onMenuOpenChange,
}: {
  model: ChatControlsModel
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
}) {
  const t = useT()
  const { loaded, access, settings, select, reload, revalidate } = model
  const container = usePortalContainer()
  const gateModel = gateFor(loaded, t('composer.switchingModel'))
  const view = loaded.status === 'ready' ? loaded.view : null
  const defaults = view?.defaults
  const shownRef = view ? shownModelRef(settings.model, defaults?.model ?? null, view.models) : null
  const fallbackRef = settings.model ?? defaults?.model ?? null
  const fallbackName = modelIdName(
    fallbackRef ? fallbackRef.slice(fallbackRef.indexOf('/') + 1) : MANIFEST_DEFAULT_CHAT.slug,
  )
  const rawName = view && shownRef ? modelName(view, shownRef) : fallbackName
  const levels = view ? thinkingLevelsFor(view, shownRef) : []
  const effort = shownEffort(
    settings.thinkingLevel,
    defaults?.thinkingLevel ?? null,
    levels.map((level) => level.id),
  )
  const name = compactModelName(rawName)
  const shownOption = view?.models.find((option) => option.ref === shownRef)
  const ring = (
    <ComposerUsageRing
      provider={shownOption?.provider}
      account={shownOption?.account}
      identity={shownOption?.accountIdentity}
    />
  )
  const effortLabel = composerEffortLabel(effort)
  const label = t('composer.modelAndEffortWith', { text: `${name} ${effortLabel}` })
  const status = modelListStatus(loaded, () => reload(true))
  const availability =
    status?.tone === 'error' && access.model.ok ? access.model : gateModel(access.model)
  const defaultLabel = t('composer.default')
  const defaultDetail = view ? t('composer.recommendedModel') : null
  const [olderOpen, setOlderOpen] = useState<ReadonlySet<string>>(() => new Set())
  const models = foldedModelItems(view?.models ?? [], shownRef, olderOpen)
  const efforts: Item[] = levels.map((level) => ({
    id: level.id,
    label: composerEffortLabel(level.id),
  }))
  const rows = models.length + efforts.length + 2
  const chip = (
    <>
      <span className="control-chip-text">{name}</span>
      <span className="composer-model-effort" data-effort={effort}>
        {effortLabel}
      </span>
    </>
  )

  if (!availability.ok) {
    return (
      <div className="composer-model">
        {ring}
        <Hint label={availability.reason} side="top">
          <button
            type="button"
            className="control-chip"
            data-tone={status?.tone === 'error' ? 'warning' : undefined}
            aria-label={`${label}. ${availability.reason}`}
            aria-disabled="true"
          >
            {chip}
          </button>
        </Hint>
      </div>
    )
  }

  return (
    <div className="composer-model">
      {ring}
      <DropdownMenu.Root
        {...(menuOpen === undefined ? {} : { open: menuOpen })}
        onOpenChange={(next) => {
          if (next) revalidate()
          onMenuOpenChange?.(next)
        }}
      >
        <DropdownMenu.Trigger
          className="control-chip"
          data-tone={status?.tone === 'error' ? 'warning' : undefined}
          aria-label={label}
        >
          {chip}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content
            className={`menu composer-model-menu${rows > SCROLL_AFTER ? ' menu-scroll' : ''}`}
            side="top"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            aria-label={t('composer.modelAndEffort')}
          >
            <DropdownMenu.RadioGroup
              className="composer-model-choices"
              value={
                settings.model ?? (settings.thinkingLevel === null ? DEFAULT_CHOICE : 'unselected')
              }
              onValueChange={(id) =>
                select(id === DEFAULT_CHOICE ? { model: null, thinkingLevel: null } : { model: id })
              }
            >
              <DropdownMenu.RadioItem
                value={DEFAULT_CHOICE}
                className="menu-item choice-item"
                disabled={loaded.status !== 'ready' || loaded.saving}
                aria-label={defaultDetail ? `${defaultLabel} ${defaultDetail}` : defaultLabel}
              >
                <span className="choice-text">
                  <span className="menu-item-title">{defaultLabel}</span>
                  {defaultDetail && <span className="choice-detail">{defaultDetail}</span>}
                </span>
                <DropdownMenu.ItemIndicator className="choice-check">
                  <Icon name="check" size={14} />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
              {models.map((item, index) => (
                <Fragment key={item.id}>
                  {item.group && item.group !== models[index - 1]?.group && (
                    <DropdownMenu.Label className="menu-group-label model-group-heading">
                      {item.provider && (
                        <ProviderMark id={providerMarkId(item.provider)} size={12} />
                      )}
                      {item.group}
                    </DropdownMenu.Label>
                  )}
                  {item.older ? (
                    <DropdownMenu.Item
                      className="menu-item model-older"
                      aria-expanded={item.older.open}
                      onSelect={(event) => {
                        event.preventDefault()
                        setOlderOpen((open) => toggleGroup(open, item.older?.group ?? ''))
                      }}
                    >
                      <Icon name={item.older.open ? 'chevronDown' : 'chevronRight'} size={14} />
                      <span className="menu-item-title">{t('composer.olderModels')}</span>
                    </DropdownMenu.Item>
                  ) : (
                    <MenuItem item={item} />
                  )}
                </Fragment>
              ))}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Label className="menu-group-label">
              {t('composer.effort')}
            </DropdownMenu.Label>
            <DropdownMenu.RadioGroup
              className="composer-effort-choices"
              value={settings.thinkingLevel ?? DEFAULT_CHOICE}
              onValueChange={(id) => select({ thinkingLevel: id || null })}
            >
              <DropdownMenu.RadioItem value={DEFAULT_CHOICE} className="menu-item choice-item">
                <span className="choice-text">
                  <span className="menu-item-title">{t('composer.default')}</span>
                </span>
                <DropdownMenu.ItemIndicator className="choice-check">
                  <Icon name="check" size={14} />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
              {efforts.map((item) => (
                <MenuItem key={item.id} item={item} isEffort />
              ))}
            </DropdownMenu.RadioGroup>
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
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
