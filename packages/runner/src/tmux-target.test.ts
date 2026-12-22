import { describe, expect, it } from 'vitest'
import { parseRunId, type RunId } from './model.js'
import { parseTmuxTarget, socketOfSession, socketOfTmuxTarget, targetTmuxArgs, windowArg, withTmuxSocket, workerSession } from './tmux-target.js'

const id = parseRunId('20261115-1800-prompt') as RunId

describe('parseTmuxTarget', () => {
  it('accepts session:window when the window is the run id', () => {
    expect(parseTmuxTarget('maru-runs:20261115-1800-prompt\n', id, 'maru-runs')).toEqual({
      session: 'maru-runs',
      window: id,
    })
    expect(parseTmuxTarget('my.Session_2:20261115-1800-prompt', id, 'maru-runs')).toEqual({
      session: 'my.Session_2',
      window: id,
    })
  })

  it('falls back to the default session when tmux_target is missing', () => {
    expect(parseTmuxTarget(null, id, 'maru-runs')).toEqual({ session: 'maru-runs', window: id })
  })

  it.each([
    ['shell separator', 'maru;rm -rf ~:20261115-1800-prompt'],
    ['space', 'maru runs:20261115-1800-prompt'],
    ['leading dash', '-L:20261115-1800-prompt'],
    ['command substitution', '$(touch x):20261115-1800-prompt'],
    ['newline inside', 'maru\nother:20261115-1800-prompt'],
    ['extra colon', 'maru:runs:20261115-1800-prompt'],
    ['pane suffix', 'maru:20261115-1800-prompt.1'],
    ['window is not the run id', 'maru:20261115-1801-other'],
    ['window prefix of the run id', 'maru:20261115-1800'],
    ['empty session', ':20261115-1800-prompt'],
    ['no colon', 'maru'],
    ['empty', ''],
    ['session too long', `${'a'.repeat(129)}:20261115-1800-prompt`],
    ['tmux pattern', 'maru*:20261115-1800-prompt'],
  ])('rejects %s', (_name, content) => {
    expect(parseTmuxTarget(content, id, 'maru-runs')).toBeNull()
  })

  it('rejects an unsafe default session the same way', () => {
    expect(parseTmuxTarget(null, id, '-S /tmp/evil')).toBeNull()
  })
})

describe('windowArg', () => {
  it('asks tmux for an exact session and window match', () => {
    expect(windowArg({ session: 'maru-runs', window: id })).toBe('=maru-runs:=20261115-1800-prompt')
  })
})

describe('worker tmux servers', () => {
  it('names a Worker server from its id and hashes unsafe ids', () => {
    expect(workerSession('wrk-1')).toBe('maru-w-wrk-1')
    const unsafe = workerSession('a:b c')
    expect(unsafe).toMatch(/^maru-w-[0-9a-f]{16}$/)
    expect(workerSession('a:b c')).toBe(unsafe)
    expect(workerSession('a:b-c')).not.toBe(unsafe)
  })

  it('selects the socket only for Worker sessions and leaves everything else on the default server', () => {
    expect(socketOfSession('maru-w-wrk-1')).toBe('maru-w-wrk-1')
    expect(socketOfSession('maru-runs')).toBeNull()
    expect(socketOfSession('maru-term')).toBeNull()
    expect(socketOfTmuxTarget('maru-w-wrk-1:20261115-1800-prompt')).toBe('maru-w-wrk-1')
    expect(socketOfTmuxTarget('maru-runs:20261115-1800-prompt')).toBeNull()
    expect(withTmuxSocket('maru-runs', ['list-windows'])).toEqual(['list-windows'])
    expect(withTmuxSocket('maru-w-wrk-1', ['list-windows'])).toEqual(['-L', 'maru-w-wrk-1', 'list-windows'])
    expect(targetTmuxArgs({ session: 'maru-w-wrk-1', window: id }, ['kill-window'])).toEqual([
      '-L',
      'maru-w-wrk-1',
      'kill-window',
    ])
  })

  it('gives a local terminal session its own socket and keeps remote terminals on the default server', () => {
    expect(socketOfSession('maru-term', true)).toBe('maru-term')
    expect(socketOfSession('maru-runs', true)).toBeNull()
    expect(withTmuxSocket('maru-term', ['list-windows'], true)).toEqual([
      '-L',
      'maru-term',
      'list-windows',
    ])
    expect(withTmuxSocket('maru-term', ['list-windows'])).toEqual(['list-windows'])
    expect(targetTmuxArgs({ session: 'maru-term', window: id }, ['kill-window'], true)).toEqual([
      '-L',
      'maru-term',
      'kill-window',
    ])
    expect(targetTmuxArgs({ session: 'maru-term', window: id }, ['kill-window'])).toEqual([
      'kill-window',
    ])
  })
})
