import { describe, expect, it } from 'vitest'
import type { Message } from '../../shared/assistant'
import { suggestionAfter, suggestionSettingsOn } from './replySuggestTrigger'

const at = (seq: number): Message => ({
  id: `m${String(seq)}`,
  role: seq === 1 ? 'user' : 'assistant',
  text: 'Text',
  timestamp: seq * 1000,
  attachments: [],
  error: false,
  tool: null,
  seq,
})

describe('suggestionAfter', () => {
  it('returns the seq of the newest bot answer', () => {
    expect(suggestionAfter([at(1), at(2)], false)).toBe(2)
  })

  it('returns null while a turn runs, or when the newest row is not an answer', () => {
    expect(suggestionAfter([at(1), at(2)], true)).toBeNull()
    expect(suggestionAfter([at(1)], false)).toBeNull()
    expect(suggestionAfter(null, false)).toBeNull()
  })

  it('skips progress notes, errors, routines, and open reply cards', () => {
    const base = at(2)
    expect(suggestionAfter([at(1), { ...base, progressNote: true }], false)).toBeNull()
    expect(suggestionAfter([at(1), { ...base, error: true }], false)).toBeNull()
    expect(suggestionAfter([at(1), { ...base, routineLabel: 'Daily' }], false)).toBeNull()
    expect(
      suggestionAfter(
        [at(1), { ...base, choice: { question: 'Pick', options: [], answer: null } }],
        false,
      ),
    ).toBeNull()
    expect(
      suggestionAfter(
        [
          at(1),
          {
            ...base,
            choice: {
              question: 'Pick',
              options: [],
              answer: { by: 'option', key: 'A' },
            },
          },
        ],
        false,
      ),
    ).toBe(2)
    expect(
      suggestionAfter(
        [
          at(1),
          {
            ...base,
            run: {
              command: 'npm test',
              reason: 'Check',
              binding: '',
              approval: '',
              outcome: null,
              device: null,
              exec: null,
            },
          },
        ],
        false,
      ),
    ).toBeNull()
    expect(
      suggestionAfter(
        [
          at(1),
          {
            ...base,
            draft: {
              approval: '',
              state: 'pending',
              address: 'a@example.com',
              tool: null,
              review: null,
              expiresAt: 0,
              preview: { form: 'mapped', to: null, subject: null, body: null, attachments: [] },
            },
          },
        ],
        false,
      ),
    ).toBeNull()
  })

  it('waits for every answer and work member of the newest team post', () => {
    const post: Message = {
      ...at(1),
      teamRoute: {
        backend: 'rules',
        roles: [
          { bot: 'chief', role: 'answer' },
          { bot: 'scout', role: 'work' },
          { bot: 'reader', role: 'read' },
        ],
        done: ['chief'],
      },
    }
    expect(suggestionAfter([post, at(2)], false)).toBeNull()
    const route = post.teamRoute
    if (!route) throw new Error('missing route')
    const done: Message = {
      ...post,
      teamRoute: { backend: route.backend, roles: route.roles, done: ['chief', 'scout'] },
    }
    expect(suggestionAfter([done, at(2)], false)).toBe(2)
  })
})

describe('suggestionSettingsOn', () => {
  it('follows the server setting and waits until it has loaded', () => {
    expect(suggestionSettingsOn({ state: 'off' })).toBe(false)
    expect(suggestionSettingsOn({ state: 'loading' })).toBe(false)
    expect(
      suggestionSettingsOn({
        state: 'ready',
        defaults: {
          permission: 'guarded',
          effort: null,
          device: null,
          resume: true,
          soulApply: 'auto',
          handoff: 'ask',
          handoffSeconds: 30,
          replyStyle: null,
        },
      }),
    ).toBe(true)
    expect(
      suggestionSettingsOn({
        state: 'ready',
        defaults: {
          permission: 'guarded',
          effort: null,
          device: null,
          resume: true,
          soulApply: 'auto',
          handoff: 'ask',
          handoffSeconds: 30,
          replySuggest: false,
          replyStyle: null,
        },
      }),
    ).toBe(false)
  })

  it('turns off when this conversation switches reply suggestions off', () => {
    const ready = {
      state: 'ready' as const,
      defaults: {
        permission: 'guarded' as const,
        effort: null,
        device: null,
        resume: true,
        soulApply: 'auto' as const,
        handoff: 'ask' as const,
        handoffSeconds: 30,
        replySuggest: true,
        replyStyle: null,
      },
    }
    expect(suggestionSettingsOn(ready, null)).toBe(true)
    expect(suggestionSettingsOn(ready, {})).toBe(true)
    expect(suggestionSettingsOn(ready, { replySuggest: false })).toBe(false)
  })
})
