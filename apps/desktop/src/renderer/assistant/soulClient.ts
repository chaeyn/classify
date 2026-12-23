import {
  SOUL_CAP,
  SOUL_HEADINGS,
  SOUL_SECTIONS,
  type Soul,
  type SoulChange,
  type SoulSection,
} from '@chaeyn/classify-protocol'
import { useCallback, useEffect, useState } from 'react'
import type { SoulApi, SoulDecision, SoulResult, SoulView } from '../../shared/soul'
import { showToast } from './toasts'
import { isFake } from './demoMode'

const AT = '2026-01-02T09:00:00.000Z'

const SECTIONS: Record<SoulSection, string> = {
  role: 'Keeps the Operations runbook and the weekly status report.',
  'in-scope': '- Deploys and incident notes\n- Weekly status report',
  'out-of-scope': '- School assignments\n- Personal mail',
  'ongoing-work': '- Status report every Friday at 5 pm',
  'how-i-work': '- Short weekly reports with links first\n- Ask before restarting a service',
  outputs: '- work/reports/\n- Classify/Operations/ in the vault',
}

function render(sections: Record<SoulSection, string>): string {
  return SOUL_SECTIONS.map(
    (section) =>
      `## ${SOUL_HEADINGS[section]}\n${sections[section] ? `${sections[section]}\n` : ''}`,
  ).join('\n')
}

function change(
  id: string,
  section: SoulSection,
  before: string,
  after: string,
  source: SoulChange['source'],
  status: SoulChange['status'],
): SoulChange {
  return {
    id,
    bot: '',
    section,
    before,
    after,
    source,
    status,
    turn: null,
    createdAt: AT,
    decidedAt: status === 'pending' ? null : AT,
  }
}

export function createFakeSoulApi(): SoulApi {
  const sections = { ...SECTIONS }
  let changes: SoulChange[] = [
    change('soul-3', 'outputs', '- work/reports/', SECTIONS.outputs, 'bot', 'pending'),
    change(
      'soul-2',
      'how-i-work',
      '- Short weekly reports with links at the end\n- Ask before restarting a service',
      SECTIONS['how-i-work'],
      'bot',
      'applied',
    ),
    change('soul-1', 'role', '', SECTIONS.role, 'outside', 'applied'),
  ]
  sections.outputs = '- work/reports/'
  const view = (bot: string): SoulView => {
    const text = render(sections)
    const bytes = new TextEncoder().encode(text).length
    const soul: Soul = { text, sections: { ...sections }, extra: '', bytes, cap: SOUL_CAP }
    return { soul, changes: changes.map((row) => ({ ...row, bot })) }
  }
  const find = (id: string) => changes.find((row) => row.id === id)
  const ok = <T>(value: T): Promise<SoulResult<T>> => Promise.resolve({ ok: true, value })
  return {
    get: (bot) => ok(view(bot)),
    revert(bot, id) {
      const target = find(id)
      if (!target || target.status !== 'applied') {
        return Promise.resolve({
          ok: false,
          code: 'conflict',
          error: 'only an applied change can be reverted',
        })
      }
      sections[target.section] = target.before
      const reverted = change(
        `soul-${changes.length + 1}`,
        target.section,
        target.after,
        target.before,
        'revert',
        'applied',
      )
      changes = [
        reverted,
        ...changes.map((row) => (row.id === id ? { ...row, status: 'reverted' as const } : row)),
      ]
      return ok({ ...reverted, bot })
    },
    resolve(bot, id, decision) {
      const target = find(id)
      if (!target) return Promise.resolve({ ok: false, code: 'not_found', error: 'no such change' })
      const status = decision === 'approve' ? ('applied' as const) : ('rejected' as const)
      if (status === 'applied') sections[target.section] = target.after
      changes = changes.map((row) => (row.id === id ? { ...row, status } : row))
      return ok({ ...target, status, bot })
    },
  }
}

let fake: SoulApi | null = null

function fakeMode(): boolean {
  return (
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  )
}

let override: SoulApi | null = null

export function setSoulApi(api: SoulApi | null): void {
  override = api
}

export function getSoulApi(): SoulApi | null {
  if (override) return override
  if (fakeMode()) return (fake ??= createFakeSoulApi())
  return window.classify?.soul ?? null
}

type Loaded =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly view: SoulView }
  | { readonly state: 'failed'; readonly result: Exclude<SoulResult<SoulView>, { ok: true }> }

export function useSoul(bot: string): { loaded: Loaded; reload(): void } {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [round, setRound] = useState(0)
  useEffect(() => {
    const api = getSoulApi()
    if (!api) return
    let live = true
    void api.get(bot).then((result) => {
      if (!live) return
      setLoaded(result.ok ? { state: 'ready', view: result.value } : { state: 'failed', result })
    })
    return () => {
      live = false
    }
  }, [bot, round])
  return { loaded, reload: useCallback(() => setRound((value) => value + 1), []) }
}

export async function changeSoul(
  bot: string,
  change: string,
  action: 'revert' | SoulDecision,
  failed: (error: string) => string,
): Promise<boolean> {
  const api = getSoulApi()
  if (!api) return false
  const result =
    action === 'revert' ? await api.revert(bot, change) : await api.resolve(bot, change, action)
  if (!result.ok) showToast(failed(result.error), undefined, { tone: 'error' })
  return result.ok
}
