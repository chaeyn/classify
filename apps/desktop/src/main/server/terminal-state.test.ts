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
} from '@chaeyn/maru-protocol/terminal-state'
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

function setup(cols = 20, rows = 4) {
  const sent: Uint8Array[] = []
  const written: string[] = []
  const client = new TerminalStateClient(
    { send: (bytes) => sent.push(bytes), write: (vt) => written.push(vt) },
    cols,
    rows,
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
