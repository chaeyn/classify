import { pickRosterWorker, type WorkerView } from '@chaeyn/classify-jobs'
import { t } from '../i18n'
import { liveJobCards } from './jobEvents'

export function rosterJobSubtitle(workers: readonly WorkerView[]): string | null {
  const live = liveJobCards(workers)
  const top = pickRosterWorker(live)
  if (!top) return null
  const count = live.length
  const head = count > 1 ? t('work.rosterSubtitle', { count, title: top.title }) : top.title
  return top.progress ? `${head} · ${top.progress}` : head
}
