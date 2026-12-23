import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyTextDiff } from '@chaeyn/classify-protocol'
import { textAfterRevert } from './text-revert'

describe('textAfterRevert', () => {
  it('restores the agent write and keeps typing outside that span', () => {
    expect(textAfterRevert('hello world', 'hi world', 'hi world!')).toBe('hello world!')
  })

  it('writes the restored body as a diff so text outside the span stays', () => {
    const doc = new Y.Doc()
    doc.getText('body').insert(0, 'hi world!')
    applyTextDiff(doc.getText('body'), textAfterRevert('hello world', 'hi world', 'hi world!'))
    expect(doc.getText('body').toString()).toBe('hello world!')
    doc.destroy()
  })
})
