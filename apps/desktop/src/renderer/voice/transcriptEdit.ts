export type TextSelection = { readonly start: number; readonly end: number }

export type TranscriptEdit = {
  readonly start: number
  readonly end: number
  readonly text: string
}

export type TranscriptSession = {
  readonly start: number
  readonly end: number
  readonly active: boolean
}

type TranscriptChange = {
  readonly edit: TranscriptEdit
  readonly selection: TextSelection
  readonly session: TranscriptSession
}

type TranscriptFinal = {
  readonly edit: TranscriptEdit
  readonly selection: TextSelection
}

type TranscriptCancel = {
  readonly edit: TranscriptEdit | null
  readonly selection: TextSelection
}

export function transcriptEdit(
  value: string,
  start: number,
  end: number,
  transcript: string,
): TranscriptEdit {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lead = before === '' || /\s$/.test(before) ? '' : ' '
  const trail = after === '' || /^\s/.test(after) ? '' : ' '
  return { start, end, text: `${lead}${transcript}${trail}` }
}

export function insertTranscriptAt(
  text: string,
  selection: TextSelection | null,
  transcript: string,
): { text: string; selection: TextSelection } {
  const rawStart = selection ? Math.max(0, Math.min(text.length, selection.start)) : text.length
  const rawEnd = selection ? Math.max(rawStart, Math.min(text.length, selection.end)) : text.length
  const next = text.slice(0, rawStart) + transcript + text.slice(rawEnd)
  const caret = rawStart + transcript.length
  return { text: next, selection: { start: caret, end: caret } }
}

export function beginTranscript(value: string, selection: TextSelection | null): TranscriptSession {
  if (!selection) return { start: value.length, end: value.length, active: false }
  const start = Math.max(0, Math.min(value.length, selection.start))
  const end = Math.max(start, Math.min(value.length, selection.end))
  return { start, end, active: false }
}

function textChange(
  before: string,
  after: string,
): { start: number; end: number; inserted: number } {
  const shared = Math.min(before.length, after.length)
  let prefix = 0
  while (prefix < shared && before[prefix] === after[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < shared - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1
  }
  return {
    start: prefix,
    end: before.length - suffix,
    inserted: after.length - prefix - suffix,
  }
}

export function rebaseTranscriptSession(
  session: TranscriptSession,
  before: string,
  after: string,
): TranscriptSession {
  if (before === after) return session
  const change = textChange(before, after)
  const delta = change.inserted - (change.end - change.start)
  if (change.end <= session.start) {
    const start = Math.max(0, Math.min(after.length, session.start + delta))
    const end = Math.max(start, Math.min(after.length, session.end + delta))
    return { ...session, start, end }
  }
  if (change.start >= session.end) return session
  const start = Math.max(0, Math.min(after.length, Math.min(session.start, change.start)))
  const end = Math.max(
    start,
    Math.min(after.length, Math.max(session.end + delta, change.start + change.inserted)),
  )
  return { ...session, start, end }
}

function mapPosition(position: number, edit: TranscriptEdit): number {
  if (position <= edit.start) return position
  if (position >= edit.end) {
    return position + edit.text.length - (edit.end - edit.start)
  }
  return edit.start + edit.text.length
}

function clampSelection(selection: TextSelection, length: number): TextSelection {
  const start = Math.max(0, Math.min(length, selection.start))
  const end = Math.max(start, Math.min(length, selection.end))
  return { start, end }
}

function replaceTranscript(
  value: string,
  start: number,
  end: number,
  transcript: string,
): { edit: TranscriptEdit; value: string } {
  const edit = transcriptEdit(value, start, end, transcript)
  return { edit, value: value.slice(0, edit.start) + edit.text + value.slice(edit.end) }
}

export function applyTranscriptPartial(
  value: string,
  session: TranscriptSession,
  partial: string,
  caret: TextSelection | null,
): TranscriptChange {
  const { edit, value: nextValue } = replaceTranscript(value, session.start, session.end, partial)
  const nextSession: TranscriptSession = {
    start: edit.start,
    end: edit.start + edit.text.length,
    active: true,
  }
  let selection: TextSelection = { start: nextSession.end, end: nextSession.end }
  if (caret) {
    const collapsed = caret.start === caret.end
    const follows = session.active
      ? collapsed && caret.start === session.end
      : caret.start >= session.start && caret.end <= session.end
    selection = follows
      ? { start: nextSession.end, end: nextSession.end }
      : clampSelection(
          {
            start: mapPosition(caret.start, edit),
            end: mapPosition(caret.end, edit),
          },
          nextValue.length,
        )
  } else {
    selection = clampSelection(selection, nextValue.length)
  }
  return { edit, selection, session: nextSession }
}

export function applyTranscriptFinal(
  value: string,
  session: TranscriptSession,
  transcript: string,
): TranscriptFinal {
  const { edit, value: nextValue } = replaceTranscript(
    value,
    session.start,
    session.end,
    transcript,
  )
  const caret = Math.max(0, Math.min(nextValue.length, edit.start + edit.text.length))
  return { edit, selection: { start: caret, end: caret } }
}

export function cancelTranscript(value: string, session: TranscriptSession): TranscriptCancel {
  if (!session.active) {
    const caret = Math.max(0, Math.min(value.length, session.start))
    return { edit: null, selection: { start: caret, end: caret } }
  }
  const start = Math.max(0, Math.min(value.length, session.start))
  const end = Math.max(start, Math.min(value.length, session.end))
  const edit: TranscriptEdit = { start, end, text: '' }
  return { edit, selection: { start, end: start } }
}
