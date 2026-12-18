import { describe, expect, it } from 'vitest'
import { observedText, toDraftPreview } from './draft'

describe('observedText', () => {
  it('trims strings and drops empty ones', () => {
    expect(observedText('  Release team  ')).toBe('Release team')
    expect(observedText('   ')).toBeNull()
    expect(observedText(null)).toBeNull()
    expect(observedText(undefined)).toBeNull()
  })

  it('reads a readable name from an object and falls back to JSON', () => {
    expect(observedText({ recipient: 'Test Person' })).toBe('Test Person')
    expect(observedText({ name: 'Release team' })).toBe('Release team')
    expect(observedText({ displayName: 'Desk' })).toBe('Desk')
    expect(observedText({ title: 'Weekly' })).toBe('Weekly')
    expect(observedText({ recipient: '  ', name: 'Fallback' })).toBe('Fallback')
    expect(observedText({ channel: 'release' })).toBe('{"channel":"release"}')
  })

  it('joins arrays and never crashes on cyclic objects', () => {
    expect(observedText(['One', 'Two'])).toBe('One, Two')
    expect(observedText([{ name: 'One' }, 'Two'])).toBe('One, Two')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(observedText(cyclic)).toBeNull()
  })
})

describe('toDraftPreview', () => {
  it('copies a mapped preview and its attachments', () => {
    expect(
      toDraftPreview({
        form: 'mapped',
        address: 'mail/work',
        to: 'staff@example.com',
        subject: 'Release',
        body: 'Body',
        attachments: ['a.pdf'],
      }),
    ).toEqual({
      form: 'mapped',
      to: 'staff@example.com',
      subject: 'Release',
      body: 'Body',
      attachments: ['a.pdf'],
    })
  })

  it('keeps the table observed value and prefers the preview value', () => {
    expect(
      toDraftPreview(
        { form: 'table', address: 'chat/work', rows: [{ name: 'text', value: 'hi' }] },
        'Release team',
      ),
    ).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
      observed: 'Release team',
    })
    expect(
      toDraftPreview(
        {
          form: 'table',
          address: 'chat/work',
          rows: [{ name: 'text', value: 'hi' }],
          observed: 'Desk',
        },
        'Release team',
      ),
    ).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
      observed: 'Desk',
    })
    expect(
      toDraftPreview({
        form: 'table',
        address: 'chat/work',
        rows: [{ name: 'text', value: 'hi' }],
      }),
    ).toEqual({
      form: 'table',
      rows: [{ name: 'text', value: 'hi' }],
    })
  })
})
