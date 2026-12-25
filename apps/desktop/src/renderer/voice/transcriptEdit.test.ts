import { describe, expect, it } from 'vitest'
import {
  applyTranscriptFinal,
  applyTranscriptPartial,
  beginTranscript,
  cancelTranscript,
  insertTranscriptAt,
  rebaseTranscriptSession,
  transcriptEdit,
} from './transcriptEdit'

function applyEdit(value: string, edit: { start: number; end: number; text: string }): string {
  return value.slice(0, edit.start) + edit.text + value.slice(edit.end)
}

describe('transcriptEdit', () => {
  it('adds a space only where words would touch', () => {
    expect(transcriptEdit('Hello world', 5, 5, 'big')).toEqual({
      start: 5,
      end: 5,
      text: ' big',
    })
    expect(transcriptEdit('Ship it.Thanks', 8, 8, 'today')).toEqual({
      start: 8,
      end: 8,
      text: ' today ',
    })
    expect(transcriptEdit('Hello world', 5, 11, 'there')).toEqual({
      start: 5,
      end: 11,
      text: ' there',
    })
  })

  it('inserts at the caret, replaces a selection, and appends without a selection', () => {
    expect(insertTranscriptAt('Hello world', { start: 6, end: 6 }, 'dear ')).toEqual({
      text: 'Hello dear world',
      selection: { start: 11, end: 11 },
    })
    expect(insertTranscriptAt('Hello world', { start: 6, end: 11 }, 'there')).toEqual({
      text: 'Hello there',
      selection: { start: 11, end: 11 },
    })
    expect(insertTranscriptAt('Hello ', null, 'world')).toEqual({
      text: 'Hello world',
      selection: { start: 11, end: 11 },
    })
    expect(insertTranscriptAt('Hello', { start: 99, end: 99 }, '!')).toEqual({
      text: 'Hello!',
      selection: { start: 6, end: 6 },
    })
    expect(insertTranscriptAt('Hello', { start: 2, end: 1 }, 'X')).toEqual({
      text: 'HeXllo',
      selection: { start: 3, end: 3 },
    })
  })
})

describe('live transcript session', () => {
  it('replaces the interim range on each partial without duplication', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const first = applyTranscriptPartial(initial, session, '안녕', { start: 5, end: 5 })
    const firstValue = applyEdit(initial, first.edit)
    expect(firstValue).toBe('Hello 안녕 world')
    expect(first.selection).toEqual({ start: 8, end: 8 })
    expect(first.session).toMatchObject({ active: true })
    expect(firstValue.slice(first.session.start, first.session.end)).toBe(' 안녕')

    const second = applyTranscriptPartial(firstValue, first.session, '안녕하세요', first.selection)
    const secondValue = applyEdit(firstValue, second.edit)
    expect(secondValue).toBe('Hello 안녕하세요 world')
    expect(second.selection).toEqual({ start: 11, end: 11 })
    expect(secondValue.slice(second.session.start, second.session.end)).toBe(' 안녕하세요')

    const third = applyTranscriptPartial(
      secondValue,
      second.session,
      '안녕하세요 반가워요',
      second.selection,
    )
    expect(applyEdit(secondValue, third.edit)).toBe('Hello 안녕하세요 반가워요 world')
  })

  it('replaces the selected text with the first partial', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 6, end: 11 })
    const partial = applyTranscriptPartial(initial, session, 'there', { start: 6, end: 11 })
    expect(applyEdit(initial, partial.edit)).toBe('Hello there')
    expect(partial.selection).toEqual({ start: 11, end: 11 })
  })

  it('replaces the interim range with the final transcript and leaves the draft intact', () => {
    const initial = 'Ship it.Thanks'
    const session = beginTranscript(initial, { start: 8, end: 8 })
    const partial = applyTranscriptPartial(initial, session, 'today', { start: 8, end: 8 })
    const partialValue = applyEdit(initial, partial.edit)
    expect(partialValue).toBe('Ship it. today Thanks')

    const final = applyTranscriptFinal(partialValue, partial.session, 'today please')
    const finalValue = applyEdit(partialValue, final.edit)
    expect(finalValue).toBe('Ship it. today please Thanks')
    expect(finalValue).not.toContain('today Thanks')
    expect(final.selection).toEqual({ start: 22, end: 22 })
  })

  it('inserts the final transcript at the tracked cursor when no partial arrived', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const final = applyTranscriptFinal(initial, session, 'big')
    expect(applyEdit(initial, final.edit)).toBe('Hello big world')
    expect(final.selection).toEqual({ start: 9, end: 9 })
  })

  it('cancels by removing only the interim range and restoring the cursor', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const partial = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const partialValue = applyEdit(initial, partial.edit)
    expect(partialValue).toBe('Hello big world')
    const cancel = cancelTranscript(partialValue, partial.session)
    expect(cancel.edit && applyEdit(partialValue, cancel.edit)).toBe('Hello world')
    expect(cancel.selection).toEqual({ start: 5, end: 5 })

    const tail = applyTranscriptPartial(
      'Hello',
      beginTranscript('Hello', { start: 5, end: 5 }),
      'big',
      {
        start: 5,
        end: 5,
      },
    )
    const tailValue = `${applyEdit('Hello', tail.edit)}!`
    const tailSession = rebaseTranscriptSession(
      tail.session,
      applyEdit('Hello', tail.edit),
      tailValue,
    )
    const tailCancel = cancelTranscript(tailValue, tailSession)
    expect(tailCancel.edit && applyEdit(tailValue, tailCancel.edit)).toBe('Hello!')
    expect(tailCancel.selection).toEqual({ start: 5, end: 5 })
  })

  it('does not clear a draft or move text when nothing interim was inserted', () => {
    const session = beginTranscript('Keep this draft', { start: 4, end: 4 })
    const cancel = cancelTranscript('Keep this draft', session)
    expect(cancel.edit).toBeNull()
    expect(cancel.selection).toEqual({ start: 4, end: 4 })
  })

  it('keeps typed text before the interim and shifts the interim range', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const partial = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const partialValue = applyEdit(initial, partial.edit)
    const typedValue = `X ${partialValue}`
    const typedSession = rebaseTranscriptSession(partial.session, partialValue, typedValue)
    expect(typedValue.slice(typedSession.start, typedSession.end)).toBe(' big')

    const next = applyTranscriptPartial(typedValue, typedSession, 'bigger', { start: 2, end: 2 })
    const nextValue = applyEdit(typedValue, next.edit)
    expect(nextValue).toBe('X Hello bigger world')
    expect(next.selection).toEqual({ start: 2, end: 2 })
    expect(nextValue.slice(next.session.start, next.session.end)).toBe(' bigger')
  })

  it('keeps typed text after the interim and moves the caret with it', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const partial = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const partialValue = applyEdit(initial, partial.edit)
    const typedValue = `${partialValue} done`
    const typedSession = rebaseTranscriptSession(partial.session, partialValue, typedValue)
    expect(typedSession).toEqual(partial.session)

    const next = applyTranscriptPartial(typedValue, typedSession, 'bigger', {
      start: typedValue.length,
      end: typedValue.length,
    })
    const nextValue = applyEdit(typedValue, next.edit)
    expect(nextValue).toBe('Hello bigger world done')
    expect(next.selection).toEqual({ start: 23, end: 23 })
  })

  it('covers text typed inside the interim range and replaces it on the next partial', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const partial = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const partialValue = applyEdit(initial, partial.edit)
    const typedValue = partialValue.slice(0, 8) + '!' + partialValue.slice(8)
    const typedSession = rebaseTranscriptSession(partial.session, partialValue, typedValue)
    expect(typedValue.slice(typedSession.start, typedSession.end)).toBe(' bi!g')

    const next = applyTranscriptPartial(typedValue, typedSession, 'bigger', { start: 9, end: 9 })
    expect(applyEdit(typedValue, next.edit)).toBe('Hello bigger world')
  })

  it('keeps the caret where the person moved it', () => {
    const initial = 'Hello world'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const partial = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const partialValue = applyEdit(initial, partial.edit)
    const moved = applyTranscriptPartial(partialValue, partial.session, 'bigger', {
      start: 5,
      end: 5,
    })
    expect(moved.selection).toEqual({ start: 5, end: 5 })
    expect(applyEdit(partialValue, moved.edit)).toBe('Hello bigger world')
  })

  it('follows the interim end while the caret stays there', () => {
    const initial = 'Hello'
    const session = beginTranscript(initial, { start: 5, end: 5 })
    const first = applyTranscriptPartial(initial, session, 'big', { start: 5, end: 5 })
    const firstValue = applyEdit(initial, first.edit)
    const second = applyTranscriptPartial(firstValue, first.session, 'bigger', first.selection)
    expect(second.selection).toEqual({ start: 12, end: 12 })
  })

  it('clamps out-of-range selections and handles reversed ones', () => {
    expect(beginTranscript('Hello', { start: 99, end: 99 })).toEqual({
      start: 5,
      end: 5,
      active: false,
    })
    expect(beginTranscript('Hello', { start: 2, end: 1 })).toEqual({
      start: 2,
      end: 2,
      active: false,
    })
    expect(beginTranscript('Hello', null)).toEqual({ start: 5, end: 5, active: false })
  })
})
