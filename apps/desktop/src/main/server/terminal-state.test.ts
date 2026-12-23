import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import {
  CELL_ATTR,
  DEFAULT_CELL,
  applyOps,
  createScreen,
  decodeFrame,
  diffScreens,
  encodeFrame,
  paletteColor,
  screenEquals,
  type Cell,
  type ScreenState,
} from '@chaeyn/classify-protocol/terminal-state'
import { TerminalStateClient } from './terminal-state'

function cell(char: string, extra: Partial<Cell> = {}): Cell {
  return { ...DEFAULT_CELL, char, ...extra }
}

function textCells(text: string, extra: Partial<Cell> = {}): Cell[] {
  return [...text].map((char) => cell(char, extra))
}

function frame(
  previous: ScreenState | null,
  next: ScreenState,
  state: number,
  base: number,
  echoAck = 0,
): Uint8Array {
  return encodeFrame({
    kind: 'screen',
    stream: 0,
    state,
    base,
    echoAck,
    ops: diffScreens(previous, next),
  })
}

function setup(cols = 20, rows = 4, now: () => number = Date.now) {
  const sent: Uint8Array[] = []
  const written: string[] = []
  const client = new TerminalStateClient(
    { send: (bytes) => sent.push(bytes), write: (vt) => written.push(vt) },
    cols,
    rows,
    now,
  )
  return { client, sent, written }
}

function write(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()))
}

function line(term: Terminal, row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true) ?? ''
}

describe('TerminalStateClient', () => {
  it('applies a full frame, renders it, and acknowledges it', () => {
    const { client, sent, written } = setup()
    const next = applyOps(createScreen(20, 4), [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('hello') }] },
      { kind: 'cursor', cursor: { x: 5, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    client.receive(frame(null, next, 1, 0))
    expect(screenEquals(client.current(), next)).toBe(true)
    expect(client.state).toBe(1)
    expect(written.join('')).toContain('hello')
    const ack = decodeFrame(sent[0] ?? new Uint8Array())
    expect(ack).toMatchObject({ kind: 'ack', stream: 0, state: 1 })
  })

  it('applies an incremental frame against the acknowledged state', () => {
    const { client, sent, written } = setup()
    const first = applyOps(createScreen(20, 4), [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('one') }] },
    ])
    client.receive(frame(null, first, 1, 0))
    const second = applyOps(first, [
      { kind: 'rows', row: 1, runs: [{ x: 2, cells: textCells('two') }] },
    ])
    client.receive(frame(first, second, 2, 1))
    expect(screenEquals(client.current(), second)).toBe(true)
    expect(client.state).toBe(2)
    expect(written.at(-1)).toContain('two')
    expect(decodeFrame(sent[1] ?? new Uint8Array())).toMatchObject({ kind: 'ack', state: 2 })
  })

  it('ignores a frame whose base it does not hold', () => {
    const { client, sent } = setup()
    const first = applyOps(createScreen(20, 4), [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('one') }] },
    ])
    client.receive(frame(null, first, 1, 0))
    const second = applyOps(first, [
      { kind: 'rows', row: 1, runs: [{ x: 0, cells: textCells('two') }] },
    ])
    client.receive(frame(first, second, 2, 7))
    expect(client.state).toBe(1)
    expect(sent).toHaveLength(2)
    expect(decodeFrame(sent[1] ?? new Uint8Array())).toMatchObject({ kind: 'ack', state: 1 })
  })

  it('reports a frame it cannot read or apply instead of failing silently', () => {
    const errors: string[] = []
    const written: string[] = []
    const client = new TerminalStateClient(
      {
        send: () => undefined,
        write: (vt) => written.push(vt),
        error: (message) => errors.push(message),
      },
      20,
      4,
    )
    client.receive(new Uint8Array([0]))
    expect(errors[0]).toContain('could not read a terminal frame')
    const bad = encodeFrame({
      kind: 'screen',
      stream: 0,
      state: 1,
      base: 0,
      echoAck: 0,
      ops: [{ kind: 'rows', row: 9, runs: [] }],
    })
    client.receive(bad)
    expect(errors.at(-1)).toContain('could not apply terminal state 1')
    expect(written).toEqual([])
    expect(client.state).toBe(0)
  })

  it('numbers input frames in order', () => {
    const { client, sent } = setup()
    client.input('a')
    client.input('bc')
    const first = decodeFrame(sent[0] ?? new Uint8Array())
    const second = decodeFrame(sent[1] ?? new Uint8Array())
    expect(first).toMatchObject({ kind: 'input', stream: 0, seq: 1 })
    expect(second).toMatchObject({ kind: 'input', stream: 0, seq: 2 })
    if (first.kind !== 'input' || second.kind !== 'input') throw new Error('expected input frames')
    expect(new TextDecoder().decode(first.bytes)).toBe('a')
    expect(new TextDecoder().decode(second.bytes)).toBe('bc')
  })

  it('renders modes, title, bell, and scroll operations', () => {
    const { client, written } = setup(10, 5)
    const first = applyOps(createScreen(10, 5), [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'rows', row: 1, runs: [{ x: 0, cells: textCells('b') }] },
      { kind: 'rows', row: 2, runs: [{ x: 0, cells: textCells('c') }] },
    ])
    client.receive(frame(null, first, 1, 0))
    const second = applyOps(first, [
      { kind: 'scroll', top: 0, bottom: 4, n: 1 },
      { kind: 'modes', modes: { ...first.modes, bracketedPaste: true } },
      { kind: 'title', title: 'build' },
      { kind: 'bell' },
    ])
    client.receive(frame(first, second, 2, 1))
    const vt = written.at(-1) ?? ''
    expect(vt).toContain('\x1b[?2004h')
    expect(vt).toContain('\x1b]0;build\x07')
    expect(vt).toContain('\x07')
    expect(vt).toContain('\x1b[1;5r')
    expect(vt).toContain('\x1b[1S')
  })

  it('renders a frame that an xterm emulator reads back as the same cells', async () => {
    const { client, written } = setup(12, 2)
    const red = paletteColor(1)
    const next = applyOps(createScreen(12, 2), [
      {
        kind: 'rows',
        row: 0,
        runs: [
          {
            x: 0,
            cells: [
              cell('h', { fg: red, attrs: CELL_ATTR.bold }),
              cell('i', { fg: red, attrs: CELL_ATTR.bold }),
            ],
          },
        ],
      },
    ])
    client.receive(frame(null, next, 1, 0))
    const term = new Terminal({ cols: 12, rows: 2, scrollback: 0, allowProposedApi: true })
    await write(term, written.join(''))
    expect(line(term, 0).trimEnd()).toBe('hi')
    const first = term.buffer.active.getLine(0)?.getCell(0)
    expect(first?.isBold()).toBeTruthy()
    expect(first?.isFgPalette()).toBe(true)
    expect(first?.getFgColor()).toBe(1)
    term.dispose()
  })

  it('predicts typed characters after the server confirms the epoch', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    written.length = 0

    client.input('a')
    expect(written.join('')).toBe('')

    const echoed = applyOps(first, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 120
    client.receive(frame(first, echoed, 2, 1, 1))
    expect(client.state).toBe(2)
    written.length = 0

    clock = 130
    client.input('b')
    expect(written.join('')).toContain('b')
  })

  it('shows and underlines a prediction within one frame at 150 ms RTT', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    client.input('a')
    const echoed = applyOps(first, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 200
    client.receive(frame(first, echoed, 2, 1, 1))
    written.length = 0

    clock = 210
    client.input('b')
    expect(written.join('')).toContain('\x1b[0;4m')
  })

  it('hides predictions when the smoothed RTT is under 20 ms', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    client.input('a')
    const echoed = applyOps(first, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 60
    client.receive(frame(first, echoed, 2, 1, 1))
    written.length = 0

    clock = 70
    client.input('b')
    expect(written.join('')).toBe('')
  })

  it('stops underlining below 50 ms and stops predictions below 20 ms', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    let screen = createScreen(20, 4)
    let state = 1
    client.receive(frame(null, screen, state, 0))
    client.input('a')
    let previous = screen
    screen = applyOps(screen, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 200
    state += 1
    client.receive(frame(previous, screen, state, state - 1, 1))

    let lastUnderlined = 0
    let lastShown = 0
    for (let at = 1; at <= 18; at++) {
      const char = String.fromCharCode(97 + (at % 26))
      written.length = 0
      client.input(char)
      const vt = written.join('')
      if (vt.includes('\x1b[0;4m')) lastUnderlined = at
      if (vt.includes(char)) lastShown = at
      const x = at < 19 ? at : 19
      previous = screen
      screen = applyOps(screen, [
        { kind: 'rows', row: 0, runs: [{ x, cells: textCells(char) }] },
        {
          kind: 'cursor',
          cursor: { x: Math.min(x + 1, 19), y: 0, visible: true, blinking: true, shape: 'block' },
        },
      ])
      clock += 10
      state += 1
      client.receive(frame(previous, screen, state, state - 1, at + 1))
    }
    expect(lastUnderlined).toBeGreaterThan(0)
    expect(lastShown).toBeGreaterThan(lastUnderlined)
    expect(lastShown).toBeLessThan(18)
    written.length = 0
    client.input('z')
    expect(written.join('')).toBe('')
  })

  it('drops a wrong prediction, redraws the server cell, and restarts the epoch', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    client.input('a')
    const echoed = applyOps(first, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 120
    client.receive(frame(first, echoed, 2, 1, 1))
    clock = 130
    client.input('x')
    expect(written.join('')).toContain('x')
    written.length = 0

    const corrected = applyOps(echoed, [
      { kind: 'rows', row: 0, runs: [{ x: 1, cells: textCells('y') }] },
      { kind: 'cursor', cursor: { x: 2, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    client.receive(frame(echoed, corrected, 3, 2, 2))
    expect(written.join('')).toContain('y')
    expect(written.join('')).not.toContain('x')
    written.length = 0

    clock = 140
    client.input('z')
    expect(written.join('')).toBe('')
  })

  it('never shows a password prompt that the server does not echo', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    written.length = 0

    client.input('s')
    expect(written.join('')).toBe('')
    clock = 120
    client.receive(frame(first, first, 2, 1, 1))
    expect(written.join('')).not.toContain('s')
    written.length = 0

    clock = 130
    client.input('e')
    expect(written.join('')).toBe('')
  })

  it('starts a new epoch after Enter', () => {
    let clock = 0
    const { client, written } = setup(20, 4, () => clock)
    const first = createScreen(20, 4)
    client.receive(frame(null, first, 1, 0))
    client.input('a')
    const echoed = applyOps(first, [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('a') }] },
      { kind: 'cursor', cursor: { x: 1, y: 0, visible: true, blinking: true, shape: 'block' } },
    ])
    clock = 120
    client.receive(frame(first, echoed, 2, 1, 1))
    client.input('b')
    expect(written.join('')).toContain('b')
    written.length = 0

    client.input('\r')
    written.length = 0
    client.input('c')
    expect(written.join('')).toBe('')
  })

  it('renders a changed row without touching the rest of the screen', () => {
    const { client, written } = setup(10, 3)
    const first = applyOps(createScreen(10, 3), [
      { kind: 'rows', row: 0, runs: [{ x: 0, cells: textCells('top') }] },
      { kind: 'rows', row: 1, runs: [{ x: 0, cells: textCells('middle') }] },
    ])
    client.receive(frame(null, first, 1, 0))
    const second = applyOps(first, [
      { kind: 'rows', row: 2, runs: [{ x: 0, cells: textCells('bottom') }] },
    ])
    client.receive(frame(first, second, 2, 1))
    const vt = written.at(-1) ?? ''
    expect(vt).toContain('bottom')
    expect(vt).not.toContain('top')
    expect(vt).not.toContain('middle')
  })
})
