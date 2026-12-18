import { describe, expect, it } from 'vitest'
import type { DraftCard } from '../../shared/assistant'
import {
  changedFields,
  draftEditFields,
  editArguments,
  isEditableArgument,
  resolveMappedArgument,
} from './draftEdit'

const MAPPED: DraftCard = {
  approval: 'draft-1',
  state: 'pending',
  address: 'mail/work',
  tool: 'send_message',
  review: null,
  expiresAt: 0,
  preview: {
    form: 'mapped',
    to: 'staff@example.com',
    subject: 'Release checklist',
    body: 'Edited body',
    attachments: [],
  },
  arguments: {
    to: 'staff@example.com',
    subject: 'Release checklist',
    responseStatus: 'Edited body',
  },
}

describe('draft editing helpers', () => {
  it('matches the server editable argument names', () => {
    for (const name of [
      'contents',
      'content',
      'text',
      'body',
      'message',
      'subject',
      'title',
      'description',
      'comment',
      'caption',
      'note',
      'prompt',
    ]) {
      expect(isEditableArgument(name), name).toBe(true)
    }
    for (const name of [
      'to',
      'cc',
      'bcc',
      'recipient',
      'recipients',
      'email',
      'channel',
      'roomId',
      'chat_id',
      'ids',
      'token',
      'confirmToken',
      'confirmation_token',
      'approve-token',
      'approvalToken',
    ]) {
      expect(isEditableArgument(name), name).toBe(false)
    }
  })

  it('resolves a mapped body stored under another argument name', () => {
    expect(resolveMappedArgument('body', 'Edited body', MAPPED.arguments)).toBe('responseStatus')
    expect(resolveMappedArgument('subject', 'Release checklist', MAPPED.arguments)).toBe('subject')
    expect(resolveMappedArgument('body', 'Edited body', undefined)).toBeNull()
    expect(
      resolveMappedArgument('body', 'Edited body', { a: 'Edited body', b: 'Edited body' }),
    ).toBeNull()
    expect(
      draftEditFields(MAPPED).map((field) => ({ kind: field.kind, name: field.name })),
    ).toEqual([
      { kind: 'subject', name: 'subject' },
      { kind: 'body', name: 'responseStatus' },
    ])
  })

  it('adds table editors only for editable string rows', () => {
    const table: DraftCard = {
      ...MAPPED,
      preview: {
        form: 'table',
        rows: [
          { name: 'channel', value: 'release' },
          { name: 'contents', value: 'Hello' },
          { name: 'count', value: '2' },
        ],
        observed: 'Release team',
      },
      arguments: { channel: 'release', contents: 'Hello', count: 2 },
    }
    expect(draftEditFields(table)).toEqual([{ kind: 'row', name: 'contents', value: 'Hello' }])
  })

  it('builds changed arguments from the full argument map', () => {
    const fields = draftEditFields(MAPPED)
    expect(
      changedFields(fields, { subject: 'Release checklist', responseStatus: 'Edited body' }),
    ).toEqual({})
    const changed = changedFields(fields, {
      subject: 'Release checklist',
      responseStatus: 'New body',
    })
    expect(changed).toEqual({ responseStatus: 'New body' })
    expect(editArguments(MAPPED.arguments, changed)).toEqual({
      to: 'staff@example.com',
      subject: 'Release checklist',
      responseStatus: 'New body',
    })
    expect(editArguments(undefined, changed)).toEqual({ responseStatus: 'New body' })
  })
})
