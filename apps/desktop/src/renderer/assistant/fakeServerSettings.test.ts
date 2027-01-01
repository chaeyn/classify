import { describe, expect, it } from 'vitest'
import { HANDOFF_SECONDS_DEFAULT } from '@chaeyn/classify-protocol'
import { createFakeServerSettings } from './fakeServerSettings'

describe('fake server settings', () => {
  it('uses the shared hand-off countdown default', async () => {
    expect(await createFakeServerSettings().snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoff: 'ask', handoffSeconds: HANDOFF_SECONDS_DEFAULT },
    })
  })

  it('keeps an explicit hand-off countdown through update', async () => {
    const settings = createFakeServerSettings()
    expect(await settings.update({ handoffSeconds: 300 })).toEqual({ ok: true })
    expect(await settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoffSeconds: 300 },
    })
  })
})
