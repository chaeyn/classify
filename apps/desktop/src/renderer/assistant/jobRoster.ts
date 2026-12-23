import { pickRosterWorker } from '@chaeyn/classify-jobs'
import type { WorkerView } from '../../shared/jobs'
import { t } from '../i18n'
import { liveJobCards } from './jobEvents'
import { workerActivityLine } from './workerView'

export function rosterJobSubtitle(workers: readonly WorkerView[]): string | null {
  const live = liveJobCards(workers)
  const top = pickRosterWorker(live)
  if (!top) return null
  const count = live.length
  const head = count > 1 ? t('work.rosterSubtitle', { count, title: top.title }) : top.title
  const line = workerActivityLine(top)
  return line ? `${head} · ${line}` : head
}
