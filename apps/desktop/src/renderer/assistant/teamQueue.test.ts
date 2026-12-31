import { describe, expect, it } from 'vitest'
import { keyedQueueAction, type KeyedQueueItem } from './store'

const entries: KeyedQueueItem[] = [
  { sessionKey: 'agent:lead:group-desk', item: { turnId: 't1', messageId: 'm1', text: 'one' } },
  { sessionKey: 'agent:ada:seat-desk', item: { turnId: 't2', messageId: 'm2', text: 'two' } },
  { sessionKey: 'agent:ada:seat-desk', item: { turnId: 't3', messageId: 'm3', text: 'three' } },
]

describe('team queue', () => {
  it('sends a queue action to the conversation that holds the item', () => {
    expect(keyedQueueAction(entries, { kind: 'send-now', turnId: 't2' })).toEqual({
      sessionKey: 'agent:ada:seat-desk',
      action: { kind: 'send-now', turnId: 't2' },
    })
    expect(keyedQueueAction(entries, { kind: 'remove', turnId: 't1' })?.sessionKey).toBe(
      'agent:lead:group-desk',
    )
    expect(keyedQueueAction(entries, { kind: 'remove', turnId: 'gone' })).toBeNull()
  })

  it('turns a move in the joined list into a move inside that conversation', () => {
    expect(keyedQueueAction(entries, { kind: 'move', turnId: 't3', index: 1 })).toEqual({
      sessionKey: 'agent:ada:seat-desk',
      action: { kind: 'move', turnId: 't3', index: 0 },
    })
  })

  it('moves a waiting turn down to its final position within a session', () => {
    expect(keyedQueueAction(entries, { kind: 'move', turnId: 't2', index: 2 })).toEqual({
      sessionKey: 'agent:ada:seat-desk',
      action: { kind: 'move', turnId: 't2', index: 1 },
    })
  })
})
