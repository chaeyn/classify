import { TASK_TIERS, type TaskTierName } from '@chaeyn/classify-protocol'
import type { WorkerModelDefault, WorkerTaskTables } from './jobs'

export type WorkerModelDefaultResolution =
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'model'; readonly model: string }
  | { readonly kind: 'tier'; readonly tier: TaskTierName; readonly model: string }
  | { readonly kind: 'tier-unset'; readonly tier: TaskTierName }
  | { readonly kind: 'tier-unreadable'; readonly tier: TaskTierName }

export type WorkerModelSettings = {
  readonly folder: string | null
  readonly tasks: WorkerTaskTables | null
}

function trimmed(folder: string): string {
  const cut = folder.replace(/\/+$/, '')
  return cut.length === 0 ? '/' : cut
}

function covers(pinFolder: string, folder: string): boolean {
  const base = trimmed(pinFolder)
  const target = trimmed(folder)
  return target === base || target.startsWith(`${base}/`)
}

function coveringEntry<T extends { readonly folder: string }>(
  entries: readonly T[],
  folder: string,
): T | null {
  const covering = entries.filter((entry) => covers(entry.folder, folder))
  if (covering.length === 0) return null
  return covering.reduce((best, entry) =>
    trimmed(entry.folder).length > trimmed(best.folder).length ? entry : best,
  )
}

export function workerDefaultModelFor(
  defaults: readonly WorkerModelDefault[],
  bot: string,
  folder: string,
): string | undefined {
  const workspace = coveringEntry(
    defaults
      .filter((entry) => entry.scope === 'workspace')
      .map((entry) => ({ ...entry, folder: entry.target })),
    folder,
  )
  const botDefault = defaults.find((entry) => entry.scope === 'bot' && entry.target === bot) ?? null
  return workspace?.model ?? botDefault?.model
}

export function resolveWorkerModelDefault({
  defaults,
  settings,
  bot,
  folder,
}: {
  readonly defaults: readonly WorkerModelDefault[] | null
  readonly settings: WorkerModelSettings | null
  readonly bot: string
  readonly folder: string
}): WorkerModelDefaultResolution {
  if (defaults === null || settings === null) return { kind: 'unreadable' }
  const typed = folder.trim()
  const effectiveFolder = typed !== '' ? typed : (settings.folder ?? '~')
  const model = workerDefaultModelFor(defaults, bot, effectiveFolder)
  if (model === undefined) return { kind: 'none' }
  if (!(TASK_TIERS as readonly string[]).includes(model)) return { kind: 'model', model }
  const tier = model as TaskTierName
  if (settings.tasks === null) return { kind: 'tier-unreadable', tier }
  const entry = settings.tasks[tier]?.model ?? null
  if (entry === null) return { kind: 'tier-unset', tier }
  return { kind: 'tier', tier, model: entry.model }
}
