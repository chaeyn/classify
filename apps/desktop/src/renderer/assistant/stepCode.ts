import type { RunStep } from '../../shared/assistant'
import { stepCommandText, stepKindOf } from './stepLabel'
import type { MessageKey } from '../i18n'

export type StepCodeTone = 'prompt' | 'add' | 'remove' | 'path'

export type StepCodeLine = {
  text: string
  tone?: StepCodeTone
}

export type StepCodeInput = {
  caption: MessageKey
  lines: StepCodeLine[]
}

export type StepCodeOutput = {
  caption: MessageKey
  text: string
  error: boolean
}

function textArg(args: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string') return value
  }
  return null
}

function parseArgs(input: string | null): Record<string, unknown> | null {
  if (!input) return null
  const trimmed = input.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function prettyJson(input: string): string {
  const trimmed = input.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return input
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return JSON.stringify(parsed, null, 2)
  } catch {
    return input
  }
}

function toLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  while (lines.length > 0 && lines.at(-1)?.trim() === '') lines.pop()
  return lines
}

function shellInput(step: RunStep): StepCodeInput | null {
  const command = stepCommandText(step)
  if (command) {
    const lines = toLines(command)
      .filter((line) => line.trim() !== '')
      .map((line) => ({ text: `> ${line}` }))
    return { caption: 'chat.work.command', lines }
  }
  if (!step.input) return null
  return {
    caption: 'chat.draft.arguments',
    lines: toLines(prettyJson(step.input)).map((text) => ({ text })),
  }
}

function patchLines(text: string): StepCodeLine[] {
  return toLines(text).map((line) => {
    if (line.startsWith('*** ') && /file:/i.test(line)) return { text: line, tone: 'path' }
    if (line.startsWith('+') && !line.startsWith('+++')) return { text: line, tone: 'add' }
    if (line.startsWith('-') && !line.startsWith('---')) return { text: line, tone: 'remove' }
    return { text: line }
  })
}

function editPairs(args: Record<string, unknown>): { old: string; added: string }[] {
  if (Array.isArray(args.edits)) {
    const edits = args.edits.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const record = entry as Record<string, unknown>
      const old = textArg(record, ['old_string', 'old_str', 'old_text', 'oldText', 'old'])
      const added = textArg(record, ['new_string', 'new_str', 'new_text', 'newText', 'new'])
      return old === null && added === null ? [] : [{ old: old ?? '', added: added ?? '' }]
    })
    if (edits.length > 0) return edits
  }
  const old = textArg(args, ['old_string', 'old_str', 'old_text', 'oldText', 'old'])
  const added = textArg(args, [
    'new_string',
    'new_str',
    'new_text',
    'newText',
    'new',
    'content',
    'text',
  ])
  if (old === null && added === null) return []
  return [{ old: old ?? '', added: added ?? '' }]
}

function editInput(step: RunStep): StepCodeInput | null {
  if (!step.input) return null
  const args = parseArgs(step.input)
  if (args) {
    const path = textArg(args, ['path', 'file_path', 'file'])
    const patch = textArg(args, ['patch', 'input'])
    const pairs = editPairs(args)
    if (path || pairs.length > 0) {
      const lines: StepCodeLine[] = []
      if (path) lines.push({ text: path, tone: 'path' })
      for (const pair of pairs) {
        if (pair.old) {
          for (const line of toLines(pair.old)) lines.push({ text: `-${line}`, tone: 'remove' })
        }
        if (pair.added) {
          for (const line of toLines(pair.added)) lines.push({ text: `+${line}`, tone: 'add' })
        }
      }
      if (lines.length > 0) return { caption: 'chat.work.changes', lines }
    }
    if (patch) return { caption: 'chat.work.changes', lines: patchLines(patch) }
    if (!patch) {
      return {
        caption: 'chat.work.changes',
        lines: toLines(JSON.stringify(args, null, 2)).map((text) => ({ text })),
      }
    }
  }
  return { caption: 'chat.work.changes', lines: patchLines(step.input) }
}

function otherInput(step: RunStep): StepCodeInput | null {
  if (!step.input) return null
  return {
    caption: 'chat.draft.arguments',
    lines: toLines(prettyJson(step.input)).map((text) => ({ text })),
  }
}

export function stepInputView(step: RunStep): StepCodeInput | null {
  const kind = stepKindOf(step)
  if (kind === 'shell') return shellInput(step)
  if (kind === 'edit') return editInput(step)
  return otherInput(step)
}

export function stepOutputView(step: RunStep): StepCodeOutput | null {
  if (step.status === 'running') return null
  if (!step.output) return null
  const error = step.status === 'error' || step.status === 'denied'
  return {
    caption: error ? 'chat.work.errorOutput' : 'chat.work.result',
    text: step.output,
    error,
  }
}
