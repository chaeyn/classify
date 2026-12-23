import {
  CELL_ATTR,
  DEFAULT_CELL,
  applyFrame,
  createScreen,
  decodeFrame,
  encodeFrame,
  type AckFrame,
  type Cell,
  type Cursor,
  type InputFrame,
  type Modes,
  type ScreenOp,
  type ScreenState,
} from '@chaeyn/classify-protocol/terminal-state'

const ESC = '\x1b'
const CSI = `${ESC}[`
const RESET = `${CSI}0m`
const RGB_FLAG = 0x1000000
const STREAM = 0

interface TerminalStateSink {
  send(bytes: Uint8Array): void
  write(vt: string): void
  error?(message: string): void
}

interface Prediction {
  readonly seq: number
  readonly char: string
  readonly x: number
  readonly y: number
}

const ECHO_DELAY_MS = 50
const SHOW_RTT_MS = 30
const HIDE_RTT_MS = 20
const UNDERLINE_RTT_MS = 80
const CLEAR_UNDERLINE_RTT_MS = 50

export class TerminalStateClient {
  private screen: ScreenState
  private stateNo = 0
  private seq = 0
  private echoed = 0
  private readonly encoder = new TextEncoder()
  private predictions: Prediction[] = []
  private predicted: { readonly x: number; readonly y: number } | null = null
  private epochConfirmed = false
  private srtt: number | null = null
  private showPredictions = false
  private underline = false
  private lastEchoAck = 0
  private readonly sentAt = new Map<number, number>()

  constructor(
    private readonly sink: TerminalStateSink,
    cols = 80,
    rows = 24,
    private readonly now: () => number = Date.now,
  ) {
    this.screen = createScreen(cols, rows)
  }

  get echoAck(): number {
    return this.echoed
  }

  get state(): number {
    return this.stateNo
  }

  current(): ScreenState {
    return this.screen
  }

  receive(bytes: Uint8Array): void {
    let frame
    try {
      frame = decodeFrame(bytes)
    } catch (error) {
      this.sink.error?.(
        `could not read a terminal frame: ${error instanceof Error ? error.message : String(error)}`,
      )
      return
    }
    if (frame.kind !== 'screen') return
    if (frame.state <= this.stateNo) return
    if (frame.base !== 0 && frame.base !== this.stateNo) {
      if (this.stateNo > 0) {
        const held: AckFrame = { kind: 'ack', stream: frame.stream, state: this.stateNo }
        this.sink.send(encodeFrame(held))
      }
      return
    }
    const previous = this.screen
    let next: ScreenState
    try {
      next = applyFrame(previous, frame)
    } catch (error) {
      this.sink.error?.(
        `could not apply terminal state ${String(frame.state)}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return
    }
    const previousRows = this.predictionRows()
    this.screen = next
    this.stateNo = frame.state
    this.echoed = frame.echoAck
    this.updateRtt(frame.echoAck)
    this.reconcile(next, frame.echoAck)
    const rows = [...new Set([...previousRows, ...this.predictionRows()])]
    let vt = renderTerminalOps(previous, next, frame.ops)
    for (const row of rows) {
      if (row >= 0 && row < next.rows) vt += rowVt(next, row)
    }
    vt += this.predictionVt()
    if (vt !== '') this.sink.write(vt)
    const ack: AckFrame = { kind: 'ack', stream: frame.stream, state: frame.state }
    this.sink.send(encodeFrame(ack))
  }

  input(data: string): void {
    if (data === '') return
    this.seq += 1
    const seq = this.seq
    this.sentAt.set(seq, this.now())
    const frame: InputFrame = {
      kind: 'input',
      stream: STREAM,
      seq,
      bytes: this.encoder.encode(data),
    }
    this.sink.send(encodeFrame(frame))
    let typed = false
    for (const char of Array.from(data)) {
      const code = char.codePointAt(0) ?? 0
      if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
        this.startEpoch()
        continue
      }
      const at = this.predicted ?? this.screen.cursor
      this.predictions.push({ seq, char, x: at.x, y: at.y })
      this.predicted = nextCell(at, this.screen.cols, this.screen.rows)
      typed = true
    }
    if (typed) {
      const vt = this.predictionVt()
      if (vt !== '') this.sink.write(vt)
    }
  }

  private predictionsVisible(): boolean {
    return this.epochConfirmed && this.showPredictions
  }

  private predictionRows(): number[] {
    return [...new Set(this.predictions.map((prediction) => prediction.y))]
  }

  private predictionVt(): string {
    if (!this.predictionsVisible() || this.predictions.length === 0) return ''
    let out = `${CSI}0m`
    for (const prediction of this.predictions) {
      out += cursorPosition(prediction)
      if (this.underline) out += `${CSI}0;4m`
      out += prediction.char
      if (this.underline) out += `${CSI}0m`
    }
    if (this.predicted !== null) out += cursorPosition(this.predicted)
    return out
  }

  private startEpoch(): void {
    const rows = this.predictionRows()
    this.predictions = []
    this.predicted = null
    this.epochConfirmed = false
    if (rows.length === 0) return
    let out = ''
    for (const row of rows) {
      if (row >= 0 && row < this.screen.rows) out += rowVt(this.screen, row)
    }
    if (out !== '') this.sink.write(out)
  }

  private updateRtt(echoAck: number): void {
    if (echoAck <= this.lastEchoAck) return
    let sent: number | undefined
    for (const [seq, at] of this.sentAt) {
      if (seq <= echoAck && (sent === undefined || at > sent)) sent = at
    }
    if (sent !== undefined) {
      const sample = Math.max(0, this.now() - sent - ECHO_DELAY_MS)
      this.srtt = this.srtt === null ? sample : this.srtt * 0.875 + sample * 0.125
      if (this.srtt > SHOW_RTT_MS) this.showPredictions = true
      else if (this.srtt < HIDE_RTT_MS) this.showPredictions = false
      if (this.srtt > UNDERLINE_RTT_MS) this.underline = true
      else if (this.srtt < CLEAR_UNDERLINE_RTT_MS) this.underline = false
    }
    for (const seq of [...this.sentAt.keys()]) {
      if (seq <= echoAck) this.sentAt.delete(seq)
    }
    this.lastEchoAck = echoAck
  }

  private reconcile(next: ScreenState, echoAck: number): void {
    if (this.predictions.length === 0) return
    const remaining: Prediction[] = []
    for (const prediction of this.predictions) {
      if (prediction.seq > echoAck) {
        remaining.push(prediction)
        continue
      }
      const cell = next.cells[prediction.y * next.cols + prediction.x]
      if (cell !== undefined && cell.char === prediction.char) {
        this.epochConfirmed = true
        continue
      }
      this.predictions = []
      this.predicted = null
      this.epochConfirmed = false
      return
    }
    this.predictions = remaining
    if (this.predictions.length === 0) this.predicted = null
  }
}

function nextCell(
  at: { readonly x: number; readonly y: number },
  cols: number,
  rows: number,
): { x: number; y: number } {
  if (at.x + 1 < cols) return { x: at.x + 1, y: at.y }
  return { x: 0, y: Math.min(at.y + 1, rows - 1) }
}

function cursorPosition(cursor: { readonly x: number; readonly y: number }): string {
  return `${CSI}${String(cursor.y + 1)};${String(cursor.x + 1)}H`
}

function cursorShape(cursor: Cursor): string {
  const base = cursor.shape === 'underline' ? 3 : cursor.shape === 'bar' ? 5 : 1
  return `${CSI}${String(cursor.blinking ? base : base + 1)} q`
}

function colorCodes(color: number, foreground: boolean): string[] {
  const base = foreground ? 30 : 40
  const bright = foreground ? 90 : 100
  const extended = foreground ? 38 : 48
  if (color >= 1 && color <= 256) {
    const index = color - 1
    if (index < 8) return [String(base + index)]
    if (index < 16) return [String(bright + index - 8)]
    return [String(extended), '5', String(index)]
  }
  if (color >= RGB_FLAG && color <= (RGB_FLAG | 0xffffff)) {
    const rgb = color & 0xffffff
    return [
      String(extended),
      '2',
      String((rgb >> 16) & 0xff),
      String((rgb >> 8) & 0xff),
      String(rgb & 0xff),
    ]
  }
  return [foreground ? '39' : '49']
}

function sgr(cell: Cell): string {
  const codes = ['0']
  if ((cell.attrs & CELL_ATTR.bold) !== 0) codes.push('1')
  if ((cell.attrs & CELL_ATTR.dim) !== 0) codes.push('2')
  if ((cell.attrs & CELL_ATTR.italic) !== 0) codes.push('3')
  if ((cell.attrs & CELL_ATTR.underline) !== 0) codes.push('4')
  if ((cell.attrs & CELL_ATTR.blink) !== 0) codes.push('5')
  if ((cell.attrs & CELL_ATTR.inverse) !== 0) codes.push('7')
  if ((cell.attrs & CELL_ATTR.invisible) !== 0) codes.push('8')
  if ((cell.attrs & CELL_ATTR.strikethrough) !== 0) codes.push('9')
  if ((cell.attrs & CELL_ATTR.overline) !== 0) codes.push('53')
  if (cell.fg !== 0) codes.push(...colorCodes(cell.fg, true))
  if (cell.bg !== 0) codes.push(...colorCodes(cell.bg, false))
  return `${CSI}${codes.join(';')}m`
}

function styleKey(cell: Cell): string {
  return `${String(cell.fg)},${String(cell.bg)},${String(cell.attrs)}`
}

function rowVt(screen: ScreenState, row: number): string {
  let out = `${CSI}${String(row + 1)};1H`
  let style = ''
  for (let x = 0; x < screen.cols; x++) {
    const cell = screen.cells[row * screen.cols + x] ?? DEFAULT_CELL
    if (cell.width === 0) continue
    const key = styleKey(cell)
    if (key !== style) {
      out += sgr(cell)
      style = key
    }
    out += cell.char === '' ? ' ' : cell.char
  }
  return out + RESET
}

function modeToggle(code: string, on: boolean): string {
  return `${CSI}?${code}${on ? 'h' : 'l'}`
}

function mouseTrackingVt(mode: Modes['mouseTracking']): string {
  const off = `${modeToggle('9', false)}${modeToggle('1000', false)}${modeToggle('1002', false)}${modeToggle('1003', false)}`
  if (mode === 'none') return off
  const code = mode === 'x10' ? '9' : mode === 'vt200' ? '1000' : mode === 'drag' ? '1002' : '1003'
  return off + modeToggle(code, true)
}

function mouseEncodingVt(encoding: Modes['mouseEncoding']): string {
  const off = `${modeToggle('1005', false)}${modeToggle('1006', false)}${modeToggle('1015', false)}${modeToggle('1016', false)}`
  if (encoding === 'default') return off
  const code =
    encoding === 'utf8'
      ? '1005'
      : encoding === 'sgr'
        ? '1006'
        : encoding === 'sgrPixels'
          ? '1016'
          : null
  return code === null ? off : off + modeToggle(code, true)
}

function modesVt(previous: Modes, next: Modes): string {
  let out = ''
  if (previous.alternateScreen !== next.alternateScreen)
    out += modeToggle('1049', next.alternateScreen)
  if (previous.applicationCursorKeys !== next.applicationCursorKeys)
    out += modeToggle('1', next.applicationCursorKeys)
  if (previous.applicationKeypad !== next.applicationKeypad)
    out += next.applicationKeypad ? `${ESC}=` : `${ESC}>`
  if (previous.bracketedPaste !== next.bracketedPaste)
    out += modeToggle('2004', next.bracketedPaste)
  if (previous.mouseTracking !== next.mouseTracking) out += mouseTrackingVt(next.mouseTracking)
  if (previous.mouseEncoding !== next.mouseEncoding) out += mouseEncodingVt(next.mouseEncoding)
  if (previous.focusEvents !== next.focusEvents) out += modeToggle('1004', next.focusEvents)
  if (previous.originMode !== next.originMode) out += modeToggle('6', next.originMode)
  if (previous.wraparound !== next.wraparound) out += modeToggle('7', next.wraparound)
  if (previous.insertMode !== next.insertMode) out += modeToggle('4', next.insertMode)
  return out
}

function scrollVt(top: number, bottom: number, n: number): string {
  const region = `${CSI}${String(top + 1)};${String(bottom + 1)}r`
  const shift = n > 0 ? `${CSI}${String(n)}S` : `${CSI}${String(-n)}T`
  return `${region}${shift}${CSI}r`
}

function stripControls(text: string): string {
  let out = ''
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue
    out += char
  }
  return out
}

function titleVt(title: string): string {
  return `${ESC}]0;${stripControls(title)}\x07`
}

function renderTerminalOps(
  previous: ScreenState,
  next: ScreenState,
  ops: readonly ScreenOp[],
): string {
  let out = ''
  let full = false
  const dirty = new Set<number>()
  for (const op of ops) {
    switch (op.kind) {
      case 'size':
        full = true
        break
      case 'modes':
        out += modesVt(previous.modes, op.modes)
        if (previous.modes.alternateScreen !== op.modes.alternateScreen) full = true
        break
      case 'title':
        out += titleVt(op.title)
        break
      case 'scroll':
        out += scrollVt(op.top, op.bottom, op.n)
        for (let row = op.top; row <= op.bottom; row++) dirty.add(row)
        break
      case 'rows':
        dirty.add(op.row)
        break
      case 'bell':
        out += '\x07'
        break
      case 'cursor':
        break
    }
  }
  if (full) {
    out += `${CSI}2J${CSI}H`
    for (let row = 0; row < next.rows; row++) dirty.add(row)
  }
  if (dirty.size === 0 && out === '') return ''
  const origin = next.modes.originMode
  if (origin) out += modeToggle('6', false)
  for (const row of [...dirty].sort((a, b) => a - b)) {
    if (row >= 0 && row < next.rows) out += rowVt(next, row)
  }
  out += cursorPosition(next.cursor)
  out += next.cursor.visible ? modeToggle('25', true) : modeToggle('25', false)
  out += cursorShape(next.cursor)
  if (origin) out += modeToggle('6', true)
  return out
}
