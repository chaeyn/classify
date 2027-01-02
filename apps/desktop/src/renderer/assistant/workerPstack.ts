import type { WorkerPstack, WorkerView } from '../../shared/jobs'
import { t } from '../i18n'

const PSTACK_STATES = new Set<string>(['active', 'loaded', 'missing', 'unsupported', 'disabled'])

export type WorkerPstackDisplay = {
  readonly state: WorkerPstack['state']
  readonly text: string
}

function pstackDisplay(pstack: WorkerPstack): WorkerPstackDisplay {
  switch (pstack.state) {
    case 'active': {
      const base = pstack.version
        ? t('work.pane.pstack.active', { version: pstack.version })
        : t('work.pane.pstack.activeNoVersion')
      const entry =
        pstack.entry === 'default'
          ? t('work.pane.pstack.entryDefault')
          : pstack.entry === 'explicit'
            ? t('work.pane.pstack.entryExplicit')
            : null
      return { state: 'active', text: entry ? `${base} · ${entry}` : base }
    }
    case 'loaded':
      return {
        state: 'loaded',
        text: pstack.version
          ? t('work.pane.pstack.loaded', { version: pstack.version })
          : t('work.pane.pstack.loadedNoVersion'),
      }
    case 'missing':
      return {
        state: 'missing',
        text: pstack.reason
          ? t('work.pane.pstack.missingReason', { reason: pstack.reason })
          : t('work.pane.pstack.missing'),
      }
    case 'unsupported':
      return {
        state: 'unsupported',
        text: pstack.reason
          ? t('work.pane.pstack.unsupportedReason', { reason: pstack.reason })
          : t('work.pane.pstack.unsupported'),
      }
    case 'disabled':
      return { state: 'disabled', text: t('work.pane.pstack.disabled') }
  }
}

export function workerPstackRow(worker: WorkerView): WorkerPstackDisplay | null {
  if (worker.kind !== 'local-agent' && worker.kind !== 'terminal') return null
  const pstack = worker.pstack
  if (!pstack || !PSTACK_STATES.has(pstack.state)) return null
  return pstackDisplay(pstack)
}
