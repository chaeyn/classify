import { useContext, useEffect, useState } from 'react'
import type { TaskModels } from '@chaeyn/maru-protocol'
import { foldModelMenu, toggleGroup } from '../../shared/model-fold'
import type { ModelOption } from '../../shared/session-settings'
import { taskMenuId, type TaskModelChoice, type TaskModelsSnapshot } from '../../shared/task-models'
import { useT } from '../i18n'
import { AssistantContext } from './context'
import { Icon } from './icons'
import { Group } from './ui'
import './model-menu.css'
import { isFake } from './demoMode'

type CatalogModel = {
  id: string
  name: string
  modelId: string
  group?: string
  status?: 'current' | 'legacy'
  isNew?: boolean
}

function modelIdOf(ref: string): string {
  const slash = ref.indexOf('/')
  return slash >= 0 ? ref.slice(slash + 1) : ref
}

function fromOption(option: ModelOption): CatalogModel {
  return {
    id: option.ref,
    name: option.name,
    modelId: modelIdOf(option.ref),
    ...(option.group ? { group: option.group } : {}),
    ...(option.status ? { status: option.status } : {}),
    ...(option.isNew ? { isNew: true } : {}),
  }
}

function fromChoice(choice: TaskModelChoice): CatalogModel {
  return {
    id: taskMenuId(choice),
    name: choice.name,
    modelId: choice.model,
    group: choice.accountLabel,
    ...(choice.status ? { status: choice.status } : {}),
    ...(choice.isNew ? { isNew: true } : {}),
  }
}

function selectedTasks(tasks: TaskModels, choices: readonly TaskModelChoice[]): Set<string> {
  const ids = new Set<string>()
  const add = (entry: { account?: string; model: string }) => {
    const match =
      choices.find(
        (choice) =>
          choice.model === entry.model &&
          (entry.account === undefined || choice.account === entry.account),
      ) ?? choices.find((choice) => choice.model === entry.model)
    ids.add(match ? taskMenuId(match) : taskMenuId(entry))
  }
  for (const tier of [tasks.default, tasks.fast, tasks.standard, tasks.deep, tasks.visual]) {
    if (tier.model) add(tier.model)
  }
  if (tasks.image) add(tasks.image)
  return ids
}

function applySnapshot(
  snapshot: TaskModelsSnapshot,
  setModels: (models: readonly CatalogModel[]) => void,
  setSelected: (ids: ReadonlySet<string>) => void,
): void {
  if (snapshot.state !== 'ready' && snapshot.state !== 'offline') return
  if (!snapshot.view) return
  setModels(snapshot.view.choices.map(fromChoice))
  setSelected(selectedTasks(snapshot.view.tasks, snapshot.view.choices))
}

export function ModelCatalog() {
  const environment = useContext(AssistantContext)
  const fake =
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  const [models, setModels] = useState<readonly CatalogModel[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set())
  const t = useT()

  useEffect(() => {
    if (!fake) return
    const store = environment?.store
    if (!store) return
    let live = true
    void store
      .controls({ agentId: 'chief', sessionKey: null })
      .then((view) => {
        if (!live) return
        setModels(view.models.map(fromOption))
        setSelected(new Set(view.defaults.model ? [view.defaults.model] : []))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [environment, fake])

  useEffect(() => {
    if (fake) return
    const api = window.maru?.taskModels
    if (!api) return
    let live = true
    const stop = api.onChange((snapshot) => {
      if (live) applySnapshot(snapshot, setModels, setSelected)
    })
    void api.snapshot().then((snapshot) => {
      if (live) applySnapshot(snapshot, setModels, setSelected)
    })
    return () => {
      live = false
      stop()
    }
  }, [fake])

  if (!models || models.length === 0) return null
  const rows = foldModelMenu(models, selected, openGroups)
  return (
    <Group title={t('models.availableModels')}>
      <ul className="model-catalog" aria-label={t('models.availableModels')}>
        {rows.map((row, index) => {
          const previous = rows[index - 1]
          const group = row.kind === 'model' ? row.model.group : row.group
          const previousGroup = previous
            ? previous.kind === 'model'
              ? previous.model.group
              : previous.group
            : undefined
          const showGroup = Boolean(group) && group !== previousGroup
          if (row.kind === 'older') {
            return (
              <li key={`older:${row.group}`}>
                {showGroup && <div className="model-catalog-group">{row.group}</div>}
                <button
                  type="button"
                  className="model-catalog-older"
                  aria-expanded={row.open}
                  onClick={() => setOpenGroups((current) => toggleGroup(current, row.group))}
                >
                  <Icon name={row.open ? 'chevronDown' : 'chevronRight'} size={14} />
                  {t('models.olderModels')}
                </button>
              </li>
            )
          }
          return (
            <li key={row.model.id}>
              {showGroup && <div className="model-catalog-group">{row.model.group}</div>}
              <div className="model-catalog-row" title={row.model.modelId}>
                <span className="models-name">{row.model.name}</span>
                {row.model.isNew && (
                  <span className="model-new-badge" aria-hidden="true">
                    {t('models.newBadge')}
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </Group>
  )
}
