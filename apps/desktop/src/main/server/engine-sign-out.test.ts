import { describe, expect, it } from 'vitest'
import { engineRowVisibility, engineSignOutParams } from './engine-sign-out'

describe('engine sign-out', () => {
  it('disconnects the agent on every device where it is connected and drops the sealed engine token', () => {
    let next = 0
    const key = () => `k${String(++next)}`
    const agents = [
      { device: 'device-1', name: 'grok', connected: true },
      { device: 'linux-box', name: 'grok', connected: true },
      { device: 'spare-box', name: 'grok', connected: false },
      { device: 'linux-box', name: 'codex', connected: true },
    ]
    expect(engineSignOutParams('grok', 'device-1', agents, key)).toEqual({
      disconnects: [
        { device: 'device-1', name: 'grok', key: 'k1' },
        { device: 'linux-box', name: 'grok', key: 'k2' },
      ],
      remove: { id: 'engine:grok', key: 'k3' },
    })
  })

  it('still disconnects the primary when no agent list is known', () => {
    expect(engineSignOutParams('codex', 'device-1', [], () => 'k')).toEqual({
      disconnects: [{ device: 'device-1', name: 'codex', key: 'k' }],
      remove: { id: 'engine:codex', key: 'k' },
    })
  })

  it('removes the selected Antigravity account id instead of the fixed engine id', () => {
    expect(engineSignOutParams('antigravity', 'device-1', [], () => 'k', 'antigravity-2')).toEqual({
      disconnects: [{ device: 'device-1', name: 'antigravity', key: 'k' }],
      remove: { id: 'antigravity-2', key: 'k' },
    })
  })

  it('keeps a signed-out row and hides a removed one', () => {
    expect(engineRowVisibility(true, 'out')).toBe('signed-out')
    expect(engineRowVisibility(true, 'hidden')).toBe('hidden')
    expect(engineRowVisibility(true, undefined)).toBe('signed-in')
    expect(engineRowVisibility(false, undefined)).toBe('signed-out')
  })
})
