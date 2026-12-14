import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush, Run } from '../../shared/assistant'
import { createFakeAssistant } from './fake'
import { DEMO_TURN } from './fakeDemo'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('createFakeAssistant demo turn', () => {
  it('shows work steps one at a time, then stores the demo reply with every step', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const api = createFakeAssistant({ demo: true })
    const runs: Run[] = []
    const replies: string[] = []
    api.subscribe((push: AssistantPush) => {
      if (push.type === 'run') runs.push(push.run)
      if (
        push.type === 'message' &&
        push.sessionKey === 'agent:dev:main' &&
        push.message.role === 'assistant'
      )
        replies.push(push.message.text)
    })
    const sent = await api.send({
      sessionKey: 'agent:dev:main',
      text: 'Why is it flaky?',
      attachments: [],
    })
    await vi.runAllTimersAsync()
    const own = runs.filter((run) => sent.ok && run.runId === sent.runId)

    const live = own.filter((run) => run.state === 'running' && run.steps.length > 0 && !run.draft)
    expect(live.map((run) => run.steps.length)).toEqual(
      Array.from({ length: DEMO_TURN.stepCount }, (_, index) => index + 1),
    )
    expect(live.every((run) => run.steps.at(-1)?.status === 'running')).toBe(true)
    const done = own.at(-1)
    expect(done?.state).toBe('done')
    expect(done?.steps.every((step) => step.status === 'done')).toBe(true)
    expect(done?.steps).toHaveLength(DEMO_TURN.stepCount)
    expect(replies).toEqual([DEMO_TURN.reply])
  })
})
