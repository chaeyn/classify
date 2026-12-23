import type { CatchUp } from '@chaeyn/classify-protocol'
import type { Message } from '../../shared/assistant'
import type { CatchUpApi } from '../../shared/catch-up'

export type FakeCatchUpKind = 'model' | 'structure'

export const FAKE_CATCH_UP_READ_SEQ = 1

const ROWS: readonly [Message['role'], string, Partial<Message>?][] = [
  ['user', 'Can you finish the parser refactor and send me the release notes?'],
  ['assistant', 'On it. I started a Worker for the parser refactor.'],
  [
    'assistant',
    'The parser refactor is merged. Here are the release notes.',
    {
      attachments: [{ name: 'release-notes.md', mimeType: 'text/markdown', size: 2048 }],
    },
  ],
  ['assistant', 'The nightly test Worker failed on the Windows runner.'],
  [
    'assistant',
    'Which date should we announce the release?',
    {
      choice: {
        question: 'Which date should we announce the release?',
        options: [
          { key: 'A', label: 'Monday' },
          { key: 'B', label: 'Friday' },
        ],
        answer: null,
      },
    },
  ],
]

export function catchUpThread(startedAt: number): Message[] {
  return ROWS.map(([role, text, extra], index) => ({
    id: `catch-up-${String(index + 1)}`,
    role,
    text,
    timestamp: startedAt + index * 25 * 60_000,
    seq: index + 1,
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  }))
}

function fakeCatchUpView(kind: FakeCatchUpKind): CatchUp {
  const base = { after: FAKE_CATCH_UP_READ_SEQ, through: ROWS.length, count: ROWS.length - 1 }
  if (kind === 'structure') {
    return {
      ...base,
      source: 'structure',
      done: [{ message: 'catch-up-3', kind: 'file', text: 'release-notes.md' }],
      decide: [
        { message: 'catch-up-4', kind: 'failed', text: 'Nightly tests on Windows' },
        { message: 'catch-up-5', kind: 'ask', text: 'Which date should we announce the release?' },
      ],
    }
  }
  return {
    ...base,
    source: 'model',
    done: [
      { message: 'catch-up-3', kind: 'note', text: 'Merged the parser refactor pull request.' },
      { message: 'catch-up-3', kind: 'note', text: 'Sent the release notes.' },
    ],
    decide: [
      { message: 'catch-up-4', kind: 'failed', text: 'Nightly tests on Windows' },
      { message: 'catch-up-5', kind: 'ask', text: 'Which date should we announce the release?' },
    ],
  }
}

export function createFakeCatchUpApi(kind: FakeCatchUpKind): CatchUpApi {
  let dismissed = false
  return {
    get: () => Promise.resolve({ ok: true, value: dismissed ? null : fakeCatchUpView(kind) }),
    dismiss: () => {
      dismissed = true
      return Promise.resolve({ ok: true, value: null })
    },
  }
}
