import { INPUT_MAX_BYTES, TERMINAL_SIZE, type SessionKey } from '../../shared/runs'
import type { TerminalTransport } from './terminal/transport'

const INPUT_CHUNK_UNITS = Math.floor(INPUT_MAX_BYTES / 3)

export function chunkInput(data: string, size = INPUT_CHUNK_UNITS): string[] {
  const chunks: string[] = []
  for (let start = 0; start < data.length;) {
    let end = Math.min(start + size, data.length)
    const last = data.charCodeAt(end - 1)
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--
    chunks.push(data.slice(start, end))
    start = end
  }
  return chunks
}

const cells = (n: number) => Math.min(TERMINAL_SIZE.max, Math.max(TERMINAL_SIZE.min, n))

export function sessionTransport(key: SessionKey): TerminalTransport {
  const { runs } = window.classify
  return {
    attach: (cols, rows) => runs.attach(key, cells(cols), cells(rows)),
    detach: () => runs.detach(key),
    input: (data) => {
      for (const chunk of chunkInput(data)) runs.input(key, chunk)
    },
    resize: (cols, rows) => runs.resize(key, cells(cols), cells(rows)),
    scroll: (lines) => runs.scroll(key, lines),
    onData: (callback) => runs.onData(key, callback),
    onStatus: (callback) => runs.onStatus(key, callback),
    copy: (text) => window.classify.clipboard.writeText(text),
    readClipboard: () => window.classify.clipboard.readText(),
    placeDrop: (input) => window.classify.runs.placeFiles({ kind: 'session', key }, input),
  }
}
