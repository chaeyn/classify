import { featureMissingText, QUICK_LIFETIME_MS } from '@chaeyn/classify-protocol'
import type { Message, Run } from '../../shared/assistant'
import type { QuickApi, QuickEvent, QuickSession } from '../../shared/quick'
import { isFake } from './demoMode'

type FakeQuickVariant = 'empty' | 'exchange' | 'refused' | 'outdated' | 'korean' | 'running'

const BASE_AT = Date.parse('2026-01-02T09:00:00.000Z')

function fakeQuickVariantOf(value: string | null): FakeQuickVariant {
  if (
    value === 'empty' ||
    value === 'exchange' ||
    value === 'refused' ||
    value === 'outdated' ||
    value === 'korean' ||
    value === 'running'
  ) {
    return value
  }
  return 'empty'
}

function seedMessages(variant: FakeQuickVariant): Message[] {
  if (variant === 'exchange') {
    return [
      {
        id: 'quick-q-1',
        seq: 1,
        timestamp: BASE_AT,
        role: 'user',
        text: 'What is our deploy checklist for Friday?',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
      {
        id: 'quick-s-1',
        seq: 2,
        timestamp: BASE_AT + 1000,
        role: 'tool',
        text: 'Read facts.md',
        attachments: [],
        error: false,
        tool: {
          tool: 'read',
          title: 'Read facts.md',
          input: '{"path":"facts.md"}',
          output: null,
          status: 'done',
        },
      },
      {
        id: 'quick-a-1',
        seq: 3,
        timestamp: BASE_AT + 2000,
        role: 'assistant',
        text: 'From `facts.md`, Friday deploys run the smoke suite first, post a short summary in the status report, and skip schema changes after 4 pm.',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
    ]
  }
  if (variant === 'refused') {
    return [
      {
        id: 'quick-q-1',
        seq: 1,
        timestamp: BASE_AT,
        role: 'user',
        text: 'Update facts.md to note that deploys moved to Thursday.',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
      {
        id: 'quick-s-1',
        seq: 2,
        timestamp: BASE_AT + 1000,
        role: 'tool',
        text: 'Not allowed in Quick chat',
        attachments: [],
        error: true,
        tool: {
          tool: 'edit',
          title: 'Not allowed in Quick chat',
          input: '{"path":"facts.md"}',
          output: 'Quick chat is read-only. To change anything, continue in the main chat.',
          status: 'error',
        },
      },
      {
        id: 'quick-a-1',
        seq: 3,
        timestamp: BASE_AT + 2000,
        role: 'assistant',
        text: 'I cannot edit `facts.md` in Quick chat because it is read-only. Continue in main chat and I will update it there.',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
    ]
  }
  if (variant === 'korean') {
    return [
      {
        id: 'quick-q-1',
        seq: 1,
        timestamp: BASE_AT,
        role: 'user',
        text: '금요일 배포 전에 확인해야 할 Worker 점검 항목이 뭐였지?',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
      {
        id: 'quick-s-1',
        seq: 2,
        timestamp: BASE_AT + 1000,
        role: 'tool',
        text: 'Read facts.md',
        attachments: [],
        error: false,
        tool: {
          tool: 'read',
          title: 'Read facts.md',
          input: '{"path":"facts.md"}',
          output: null,
          status: 'done',
        },
      },
      {
        id: 'quick-a-1',
        seq: 3,
        timestamp: BASE_AT + 2000,
        role: 'assistant',
        text: '`facts.md`에 따르면 금요일 배포 전에 실행 중인 Worker 상태를 확인하고, 스모크 테스트를 마친 뒤 주간 상태 보고서에 요약을 남겨야 해요.',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
    ]
  }
  if (variant === 'running') {
    return [
      {
        id: 'quick-q-1',
        seq: 1,
        timestamp: BASE_AT,
        role: 'user',
        text: 'What is our deploy checklist for Friday?',
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: 'quick-turn-1',
      },
    ]
  }
  return []
}

function seedRun(variant: FakeQuickVariant, bot: string, conversation: string): Run | null {
  if (variant !== 'running') return null
  return {
    runId: 'quick-run-1',
    sessionKey: conversation,
    agentId: bot,
    state: 'running',
    startedAt: BASE_AT + 500,
    endedAt: null,
    draft: 'Checking `facts.md` for Friday deploy steps…',
    progress: null,
    steps: [
      {
        id: 'quick-step-1',
        tool: 'read',
        title: 'Read facts.md',
        input: '{"path":"facts.md"}',
        output: null,
        status: 'running',
        startedAt: BASE_AT + 600,
        endedAt: null,
      },
    ],
    error: null,
  }
}

export function createFakeQuickApi(variant: FakeQuickVariant = 'empty'): QuickApi {
  const listeners = new Set<(event: QuickEvent) => void>()
  const sessions = new Map<
    string,
    { conversation: string; expiresAt: string; messages: Message[]; run: Run | null }
  >()
  let seq = 10

  const emit = (event: QuickEvent) => {
    for (const listener of listeners) listener(event)
  }

  const ensureSession = (bot: string) => {
    const existing = sessions.get(bot)
    if (existing) return existing
    const conversation = `fake-quick-${bot}-${String(seq++)}`
    const created = {
      conversation,
      expiresAt: new Date(Date.now() + QUICK_LIFETIME_MS).toISOString(),
      messages: seedMessages(variant),
      run: seedRun(variant, bot, conversation),
    }
    sessions.set(bot, created)
    return created
  }

  return {
    async open(bot) {
      if (variant === 'outdated') {
        const missing = { side: 'server' as const, feature: 'quick.open' as const }
        return { ok: false, code: 'outdated', error: featureMissingText(missing), missing }
      }
      const session = ensureSession(bot)
      const value: QuickSession = {
        bot,
        conversation: session.conversation,
        expiresAt: session.expiresAt,
        messages: [...session.messages],
        run: session.run,
      }
      return { ok: true, value }
    },
    async send(conversation, text) {
      const entry = [...sessions.values()].find((item) => item.conversation === conversation)
      if (!entry) return { ok: false, code: 'not_found', error: 'no quick chat' }
      const turn = `fake-quick-turn-${String(seq++)}`
      const userId = `fake-quick-user-${String(seq++)}`
      const replyId = `fake-quick-reply-${String(seq++)}`
      const now = Date.now()
      const question: Message = {
        id: userId,
        seq: seq++,
        timestamp: now,
        role: 'user',
        text,
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: turn,
      }
      const reply: Message = {
        id: replyId,
        seq: seq++,
        timestamp: now + 50,
        role: 'assistant',
        text: `Checked your notes for "${text.trim()}". Nothing was saved to memory.`,
        attachments: [],
        error: false,
        tool: null,
        serverTurnId: turn,
      }
      entry.messages = [...entry.messages, question, reply]
      emit({ type: 'message', conversation, message: question })
      emit({ type: 'message', conversation, message: reply })
      return { ok: true, value: { message: userId, turn } }
    },
    async stop(conversation) {
      const entry = [...sessions.values()].find((item) => item.conversation === conversation)
      if (entry?.run) {
        const stopped: Run = { ...entry.run, state: 'aborted', endedAt: Date.now() }
        entry.run = null
        emit({ type: 'run', conversation, run: stopped })
      }
      return { ok: true, value: undefined }
    },
    async retry(_conversation, turn) {
      return { ok: true, value: { turn } }
    },
    async clear(bot) {
      const existing = sessions.get(bot)
      if (existing) {
        sessions.delete(bot)
        emit({ type: 'cleared', bot, conversation: existing.conversation })
      }
      return { ok: true, value: undefined }
    },
    async continueInMain(_conversation, _message, id) {
      return { ok: true, value: { message: id, turn: `fake-main-turn-${String(seq++)}` } }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

let fakeKey: string | null = null
let fake: QuickApi | null = null
let override: QuickApi | null = null

function fakeMode(): URLSearchParams | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  return isFake(query.get('fake')) ? query : null
}

export function setQuickApi(api: QuickApi | null): void {
  override = api
}

export function getQuickApi(): QuickApi | null {
  if (override) return override
  const query = fakeMode()
  if (query) {
    const variant = fakeQuickVariantOf(query.get('fakeQuick'))
    if (fake === null || fakeKey !== variant) {
      fakeKey = variant
      fake = createFakeQuickApi(variant)
    }
    return fake
  }
  return window.classify?.quick ?? null
}
