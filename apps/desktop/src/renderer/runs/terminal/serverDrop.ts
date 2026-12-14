import type { MaruServerReach } from '../../../shared/connection'
import { isSshHost } from '../../../shared/runs'
import type {
  TerminalDropInput,
  TerminalDropResult,
  TerminalDropTarget,
} from '../../../shared/terminal-drop'
import { t } from '../../i18n'

function loopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1'
  } catch {
    return false
  }
}

export function serverDropTarget(
  reach: MaruServerReach | null,
): TerminalDropTarget | { readonly error: string } {
  if (!reach) return { kind: 'here' }
  if (reach.kind === 'ssh') {
    return isSshHost(reach.host)
      ? { kind: 'ssh', host: reach.host }
      : { error: t('runs.drop.uploadFailed') }
  }
  if (reach.kind === 'key') return { error: t('runs.drop.uploadFailed') }
  return loopbackUrl(reach.url) ? { kind: 'here' } : { error: t('runs.drop.uploadFailed') }
}

export async function placeOnServer(
  input: TerminalDropInput,
  io: {
    reach(): Promise<MaruServerReach | null>
    place(target: TerminalDropTarget, input: TerminalDropInput): Promise<TerminalDropResult>
  },
): Promise<TerminalDropResult> {
  try {
    const target = serverDropTarget(await io.reach())
    if ('error' in target) return { ok: false, reason: target.error }
    return await io.place(target, input)
  } catch {
    return { ok: false, reason: t('runs.drop.placeFailed') }
  }
}

export function placeServerTerminalDrop(input: TerminalDropInput): Promise<TerminalDropResult> {
  return placeOnServer(input, {
    reach: async () => (await window.maru?.connection.maruServer.get())?.reach ?? null,
    place: (target, drop) =>
      window.maru?.runs.placeFiles(target, drop) ??
      Promise.resolve({ ok: false, reason: t('runs.drop.placeFailed') }),
  })
}
