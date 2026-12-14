import { MARU_SERVER_PORT, type MaruServerReach } from '../../shared/connection'
import { t } from '../i18n'

type ReachKind = 'address' | 'ssh'

export const REACH_KINDS: readonly { readonly id: ReachKind; readonly label: string }[] = [
  {
    id: 'address',
    get label() {
      return t('composer.reach.address')
    },
  },
  {
    id: 'ssh',
    get label() {
      return t('composer.reach.ssh')
    },
  },
]

export type ReachDraft = { kind: ReachKind; url: string; host: string; port: string }

export function draftOf(reach: MaruServerReach): ReachDraft {
  if (reach.kind === 'key')
    return { kind: 'address', url: '', host: '', port: String(MARU_SERVER_PORT) }
  return reach.kind === 'address'
    ? { kind: 'address', url: reach.url, host: '', port: String(MARU_SERVER_PORT) }
    : { kind: 'ssh', url: '', host: reach.host, port: String(reach.port) }
}

export function reachOf(draft: ReachDraft): MaruServerReach {
  return draft.kind === 'address'
    ? { kind: 'address', url: draft.url.trim() }
    : { kind: 'ssh', host: draft.host.trim(), port: Number(draft.port.trim()) }
}
