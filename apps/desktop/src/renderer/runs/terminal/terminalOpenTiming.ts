const TERMINAL_OPEN_MARKS = [
  'keyPress',
  'ipcStart',
  'shellDone',
  'ipcReturn',
  'wasmReady',
  'transportAttached',
  'firstByte',
  'firstPaint',
] as const

type TerminalOpenMark = (typeof TERMINAL_OPEN_MARKS)[number]

export type TerminalOpenMarks = Partial<Record<TerminalOpenMark, number>>

export function formatTerminalOpen(key: string, marks: TerminalOpenMarks): string {
  const origin = marks.keyPress
  const parts = TERMINAL_OPEN_MARKS.flatMap((name) => {
    const at = marks[name]
    if (at == null) return []
    const delta = origin == null ? 0 : Math.max(0, Math.round(at - origin))
    return [`${name} ${String(delta)}`]
  })
  return `terminal open ${key}: ${parts.join(', ')} ms`
}

export interface TerminalOpenTrace {
  readonly marks: TerminalOpenMarks
  mark(name: TerminalOpenMark): void
  set(name: TerminalOpenMark, at: number): void
  bind(key: string): void
}

const traces = new Map<string, TerminalOpenTrace>()

function devLog(line: string): void {
  if (import.meta.env.MODE !== 'development') return
  console.info(line)
}

export function beginTerminalOpen(now: () => number = () => performance.now()): TerminalOpenTrace {
  const marks: TerminalOpenMarks = {}
  let key = ''
  let logged = false
  let sawByte = false

  function maybeLog(): void {
    if (!key || marks.firstPaint == null) return
    queueMicrotask(() => {
      if (!key || marks.firstPaint == null) return
      const hasByte = marks.firstByte != null
      if (logged && (sawByte || !hasByte)) return
      logged = true
      sawByte = hasByte
      devLog(formatTerminalOpen(key, marks))
    })
  }

  return {
    marks,
    set(name, at) {
      if (marks[name] != null) return
      marks[name] = at
      maybeLog()
    },
    mark(name) {
      this.set(name, now())
    },
    bind(next) {
      key = next
      traces.set(next, this)
      maybeLog()
    },
  }
}

export function bindTerminalOpen(key: string, trace: TerminalOpenTrace): void {
  trace.bind(key)
}

export function terminalOpenFor(key: string): TerminalOpenTrace | undefined {
  return traces.get(key)
}
