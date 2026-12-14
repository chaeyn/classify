import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useEffect, useState } from 'react'
import {
  MAX_CHAIN_ENTRIES,
  type ChainEntry,
  type TaskPatch,
  type TaskTier,
} from '@chaeyn/maru-protocol'
import {
  parseTaskMenuId,
  TASK_ROWS,
  taskMenuId,
  type TaskModelChoice,
  type TaskModelsApi,
  type TaskModelsSnapshot,
} from '../../shared/task-models'
import { foldModelMenu, toggleGroup } from '../../shared/model-fold'
import { thinkingLabel, type Availability } from '../../shared/session-settings'
import { t } from '../../shared/i18n'
import { useT } from '../i18n'
import { ChoiceMenu } from './ChatControls'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { Group, Row } from './ui'
import './task-models.css'

const MAX_FALLBACKS = MAX_CHAIN_ENTRIES - 1
const NO_EFFORT = 'none'

function useTaskModels(api: TaskModelsApi | null): TaskModelsSnapshot {
  const [snapshot, setSnapshot] = useState<TaskModelsSnapshot>({ state: 'off' })
  useEffect(() => {
    if (!api) return
    let live = true
    const off = api.onChange((next) => {
      if (live) setSnapshot(next)
    })
    void api.snapshot().then((next) => {
      if (live) setSnapshot(next)
    })
    return () => {
      live = false
      off()
    }
  }, [api])
  return snapshot
}

function useOlderGroups(): { open: ReadonlySet<string>; toggle(group: string): void } {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  return {
    open,
    toggle(group: string) {
      setOpen((current) => toggleGroup(current, group))
    },
  }
}

function foldedChoiceItems(
  choices: readonly TaskModelChoice[],
  selected: string | null,
  openGroups: ReadonlySet<string>,
) {
  const rows = foldModelMenu(
    choices.map((choice) => ({
      ...choice,
      id: taskMenuId(choice),
      group: choice.accountLabel,
    })),
    new Set(selected ? [selected] : []),
    openGroups,
  )
  return rows.map((row) => {
    if (row.kind === 'older') {
      return {
        id: `older:${row.group}`,
        label: t('models.olderModels'),
        group: row.group,
        older: { group: row.group, open: row.open },
      }
    }
    const choice = row.model
    return {
      id: taskMenuId(choice),
      label: choice.name,
      detail: choice.accountLabel,
      group: choice.accountLabel,
      tooltip: choice.model,
      ...(choice.isNew ? { badge: t('models.newBadge') } : {}),
    }
  })
}

function availabilityOf(snapshot: TaskModelsSnapshot, saving: boolean): Availability {
  switch (snapshot.state) {
    case 'loading':
    case 'off':
      return { ok: false, reason: t('models.task.loading') }
    case 'offline':
      return { ok: false, reason: t('models.task.offline') }
    case 'failed':
      return { ok: false, reason: snapshot.error }
    case 'ready':
      return saving ? { ok: false, reason: t('common.saving') } : { ok: true }
  }
}

function choiceFor(
  choices: readonly TaskModelChoice[],
  entry: { account?: string; model: string } | null,
): TaskModelChoice | null {
  if (!entry) return null
  return (
    choices.find((choice) => choice.account === entry.account && choice.model === entry.model) ??
    choices.find((choice) => choice.model === entry.model) ??
    null
  )
}

function modelText(choices: readonly TaskModelChoice[], entry: ChainEntry | null): string {
  if (!entry) return t('models.task.noModel')
  return choiceFor(choices, entry)?.name ?? entry.model
}

function choiceMenuId(
  choices: readonly TaskModelChoice[],
  entry: ChainEntry | null,
): string | null {
  if (!entry) return null
  const choice = choiceFor(choices, entry)
  return choice ? taskMenuId(choice) : taskMenuId(entry)
}

function sameEntry(left: ChainEntry, right: ChainEntry): boolean {
  return left.account === right.account && left.model === right.model
}

export function TaskModelsSettings({ api }: { api?: TaskModelsApi | null } = {}) {
  const t = useT()
  const resolved = api === undefined ? (window.maru?.taskModels ?? null) : api
  const loaded = useTaskModels(resolved)
  const snapshot = resolved ? loaded : { state: 'off' as const }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!resolved || snapshot.state === 'off') return null

  const view = snapshot.state === 'ready' || snapshot.state === 'offline' ? snapshot.view : null
  const availability = availabilityOf(snapshot, saving)

  const save = async (patch: TaskPatch) => {
    if (!resolved) return
    setSaving(true)
    setError(null)
    const result = await resolved.update(patch)
    setSaving(false)
    if (!result.ok) setError(result.error)
  }

  const saveImage = async (image: ChainEntry | null) => {
    if (!resolved) return
    setSaving(true)
    setError(null)
    const result = await resolved.updateImage(image)
    setSaving(false)
    if (!result.ok) setError(result.error)
  }

  return (
    <Group title={t('models.task.title')}>
      {snapshot.state === 'loading' || !view ? (
        <p className="settings-empty">
          {snapshot.state === 'failed' ? snapshot.error : t('models.task.loading')}
        </p>
      ) : (
        <>
          {TASK_ROWS.map((row) => (
            <TaskModelBlock
              key={row.tier}
              title={row.title}
              description={row.description}
              tierName={row.tier}
              tier={view.tasks[row.tier]}
              choices={view.choices}
              accountChoices={view.accountChoices}
              accounts={view.accounts}
              availability={availability}
              onUpdate={(patch) => void save(patch)}
            />
          ))}
          {view.tasks.imageTool && (
            <ImageModelRow
              image={view.tasks.image ?? null}
              choices={view.choices}
              availability={availability}
              onSelect={(image) => void saveImage(image)}
            />
          )}
        </>
      )}
      {error && (
        <p className="status-line" data-tone="error" role="alert">
          <span className="status-line-dot" aria-hidden="true" />
          {t('models.couldNotSave', { error })}
        </p>
      )}
    </Group>
  )
}

function TaskModelBlock({
  title,
  description,
  tierName,
  tier,
  choices,
  accountChoices,
  accounts,
  availability,
  onUpdate,
}: {
  title: string
  description: string
  tierName: TaskPatch['tier']
  tier: TaskTier
  choices: readonly TaskModelChoice[]
  accountChoices: readonly TaskModelChoice[]
  accounts: readonly string[]
  availability: Availability
  onUpdate(patch: TaskPatch): void
}) {
  const t = useT()
  const selected = choiceFor(choices, tier.model)
  const selectedId = choiceMenuId(choices, tier.model)
  const missing =
    tier.model !== null &&
    (tier.model.account !== undefined ? !accounts.includes(tier.model.account) : selected === null)
  const older = useOlderGroups()
  const items = foldedChoiceItems(choices, selectedId, older.open)
  return (
    <div className="task-model-block">
      <Row label={title} description={description}>
        <div className="task-model-split">
          <ChoiceMenu
            name={title}
            {...(selected ? { icon: selected.icon } : {})}
            text={modelText(choices, tier.model)}
            {...(missing ? { tone: 'warning' as const } : {})}
            availability={availability}
            items={items}
            value={selectedId ?? ''}
            align="end"
            side="bottom"
            onSelect={(id) => {
              const entry = parseTaskMenuId(id)
              if (entry) onUpdate({ tier: tierName, model: entry })
            }}
            onToggleOlder={older.toggle}
          />
          <TaskOptionsMenu
            title={title}
            tierName={tierName}
            tier={tier}
            choices={choices}
            accountChoices={accountChoices}
            availability={availability}
            onUpdate={onUpdate}
          />
        </div>
      </Row>
      {tier.change && <p className="task-model-change">{tier.change}</p>}
      {missing && (
        <p className="task-model-warning" role="status">
          {t('models.task.warning')}
        </p>
      )}
    </div>
  )
}

function TaskOptionsMenu({
  title,
  tierName,
  tier,
  choices,
  accountChoices,
  availability,
  onUpdate,
}: {
  title: string
  tierName: TaskPatch['tier']
  tier: TaskTier
  choices: readonly TaskModelChoice[]
  accountChoices: readonly TaskModelChoice[]
  availability: Availability
  onUpdate(patch: TaskPatch): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const label = t('models.task.options', { title })
  if (!availability.ok) {
    return (
      <button type="button" className="icon-button" data-size="sm" aria-label={label} disabled>
        <Icon name="more" size={14} />
      </button>
    )
  }
  const selected = choiceFor(choices, tier.model)
  const efforts = [
    ...new Set([...(selected?.efforts ?? []), ...(tier.effort ? [tier.effort] : [])]),
  ]
  const used = new Set(
    [tier.model, ...tier.chain].flatMap((entry) => {
      const id = choiceMenuId(choices, entry)
      return id ? [id] : []
    }),
  )
  const addable = choices.filter((choice) => !used.has(taskMenuId(choice)))
  const pinAccounts: (TaskModelChoice & { account: string })[] =
    tier.model === null
      ? []
      : accountChoices.filter(
          (choice): choice is TaskModelChoice & { account: string } =>
            choice.account !== undefined && choice.model === tier.model?.model,
        )
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="icon-button" data-size="sm" aria-label={label}>
        <Icon name="more" size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content className="menu menu-scroll" side="bottom" align="end" sideOffset={6}>
          <DropdownMenu.Label className="menu-group-label">
            {t('models.task.effort')}
          </DropdownMenu.Label>
          {efforts.length === 0 ? (
            <DropdownMenu.Label className="menu-status">
              {t('models.task.noEffort')}
            </DropdownMenu.Label>
          ) : (
            <DropdownMenu.RadioGroup
              value={tier.effort ?? NO_EFFORT}
              onValueChange={(id) =>
                onUpdate({ tier: tierName, effort: id === NO_EFFORT ? null : id })
              }
            >
              <DropdownMenu.RadioItem value={NO_EFFORT} className="menu-item">
                {t('models.task.effortNone')}
              </DropdownMenu.RadioItem>
              {efforts.map((effort) => (
                <DropdownMenu.RadioItem key={effort} value={effort} className="menu-item">
                  {thinkingLabel(effort)}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          )}
          <DropdownMenu.Label className="menu-group-label">
            {t('models.task.fallbacks')}
          </DropdownMenu.Label>
          {tier.chain.length === 0 && addable.length === 0 ? (
            <DropdownMenu.Label className="menu-status">
              {t('models.task.noFallbacks')}
            </DropdownMenu.Label>
          ) : null}
          {tier.chain.map((entry) => (
            <DropdownMenu.Item
              key={taskMenuId(entry)}
              className="menu-item"
              onSelect={() =>
                onUpdate({
                  tier: tierName,
                  chain: tier.chain.filter((candidate) => !sameEntry(candidate, entry)),
                })
              }
            >
              {t('models.task.removeModel', { name: modelText(choices, entry) })}
            </DropdownMenu.Item>
          ))}
          {tier.chain.length >= MAX_FALLBACKS ? (
            <DropdownMenu.Label className="menu-status">
              {t('models.task.maxFallbacks', { count: MAX_FALLBACKS })}
            </DropdownMenu.Label>
          ) : (
            addable.map((choice) => (
              <DropdownMenu.Item
                key={taskMenuId(choice)}
                className="menu-item"
                onSelect={() =>
                  onUpdate({
                    tier: tierName,
                    chain: [
                      ...tier.chain,
                      choice.account === undefined
                        ? { model: choice.model }
                        : { account: choice.account, model: choice.model },
                    ],
                  })
                }
              >
                {t('models.task.addModel', { name: choice.name })}
              </DropdownMenu.Item>
            ))
          )}
          {tierName === 'default' && (
            <DropdownMenu.CheckboxItem
              className="menu-item"
              checked={tier.followChat}
              onCheckedChange={(checked) =>
                onUpdate({ tier: 'default', followChat: checked === true })
              }
            >
              {t('models.task.followChat')}
            </DropdownMenu.CheckboxItem>
          )}
          {pinAccounts.length > 0 && (
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger className="menu-item">
                {t('models.task.pinAccount')}
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal container={container}>
                <DropdownMenu.SubContent className="menu menu-scroll">
                  {pinAccounts.map((choice) => (
                    <DropdownMenu.Item
                      key={taskMenuId(choice)}
                      className="menu-item"
                      onSelect={() =>
                        onUpdate({
                          tier: tierName,
                          model: { account: choice.account, model: choice.model },
                        })
                      }
                    >
                      {choice.accountLabel}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
          )}
          <DropdownMenu.Separator className="menu-separator" />
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => onUpdate({ tier: tierName, reset: true })}
          >
            {t('models.task.reset')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function ImageModelRow({
  image,
  choices,
  availability,
  onSelect,
}: {
  image: ChainEntry | null
  choices: readonly TaskModelChoice[]
  availability: Availability
  onSelect(image: ChainEntry): void
}) {
  const t = useT()
  const selected = choiceFor(choices, image)
  const selectedId = choiceMenuId(choices, image)
  const older = useOlderGroups()
  return (
    <div className="task-model-block">
      <Row label={t('models.task.image')} description={t('models.task.imageDescription')}>
        <ChoiceMenu
          name={t('models.task.image')}
          {...(selected ? { icon: selected.icon } : {})}
          text={modelText(choices, image)}
          availability={availability}
          items={foldedChoiceItems(choices, selectedId, older.open)}
          value={selectedId ?? ''}
          align="end"
          side="bottom"
          onSelect={(id) => {
            const entry = parseTaskMenuId(id)
            if (entry) onSelect(entry)
          }}
          onToggleOlder={older.toggle}
        />
      </Row>
    </div>
  )
}
