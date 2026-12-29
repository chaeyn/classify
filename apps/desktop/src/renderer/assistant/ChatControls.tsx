import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Fragment } from 'react'
import type { Availability } from '../../shared/session-settings'
import { useT } from '../i18n'
import { ComposerOverride } from './ComposerOverride'
import { usePortalContainer } from './context'
import { Icon, type IconName } from './icons'
import { Hint } from './ui'
import { type ChatControlsModel, type MenuStatus } from './useChatControls'
import './model-menu.css'

const SCROLL_AFTER = 7

type Item = {
  id: string
  label: string
  detail?: string
  disabledReason?: string | null
  group?: string
  tooltip?: string
  badge?: string
  older?: { group: string; open: boolean }
}

export function ChoiceMenu({
  name,
  icon,
  text,
  tone,
  availability,
  items,
  value,
  align,
  side = 'top',
  compact,
  status,
  open,
  onOpen,
  onOpenChange,
  onSelect,
  onToggleOlder,
}: {
  name: string
  icon?: IconName
  text: string
  tone?: 'warning'
  availability: Availability
  items: Item[]
  value: string
  align: 'start' | 'end'
  side?: 'top' | 'bottom'
  compact?: boolean
  status?: MenuStatus | null
  open?: boolean
  onOpen?: () => void
  onOpenChange?: (open: boolean) => void
  onSelect(id: string): void
  onToggleOlder?(group: string): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const label = `${name}: ${text}`
  const rows =
    items.length +
    items.filter((item, index) => item.group && item.group !== items[index - 1]?.group).length
  const content = (
    <>
      {icon && <Icon name={icon} size={14} />}
      <span className="control-chip-text">{text}</span>
      <Icon name="chevronDown" size={12} />
    </>
  )
  if (!availability.ok) {
    return (
      <Hint label={availability.reason} side={side}>
        <button
          type="button"
          className="control-chip"
          data-tone={tone}
          aria-label={`${label}. ${availability.reason}`}
          aria-disabled="true"
        >
          {content}
        </button>
      </Hint>
    )
  }
  return (
    <DropdownMenu.Root
      {...(open === undefined ? {} : { open })}
      onOpenChange={(next) => {
        if (next) onOpen?.()
        onOpenChange?.(next)
      }}
    >
      <DropdownMenu.Trigger className="control-chip" data-tone={tone} aria-label={label}>
        {content}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className={rows > SCROLL_AFTER ? 'menu menu-scroll' : 'menu'}
          data-size={compact ? 'compact' : undefined}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={name}
        >
          <DropdownMenu.RadioGroup value={value} onValueChange={onSelect}>
            {items.map((item, index) => (
              <Fragment key={item.id}>
                {item.group && item.group !== items[index - 1]?.group && (
                  <DropdownMenu.Label className="menu-group-label">{item.group}</DropdownMenu.Label>
                )}
                {item.older ? (
                  <DropdownMenu.Item
                    className="menu-item model-older"
                    aria-expanded={item.older.open}
                    onSelect={(event) => {
                      event.preventDefault()
                      onToggleOlder?.(item.older?.group ?? '')
                    }}
                  >
                    <Icon name={item.older.open ? 'chevronDown' : 'chevronRight'} size={14} />
                    <span className="menu-item-title">{t('composer.olderModels')}</span>
                  </DropdownMenu.Item>
                ) : (
                  <DropdownMenu.RadioItem
                    value={item.id}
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
                        <span
                          className="menu-item-title"
                          {...(item.tooltip ? { title: item.tooltip } : {})}
                        >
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
                )}
              </Fragment>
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
  )
}

export function ModelControls(props: {
  model: ChatControlsModel
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  scope?: 'composer' | 'none'
  busy?: boolean
}) {
  return <ComposerOverride {...props} />
}
