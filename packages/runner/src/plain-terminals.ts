import { posix } from 'node:path'
import type { SessionKey, TerminalSummary } from './model.js'
import type { Pty, RunSink, SpawnPty, TermSize } from './attachments.js'
import type { RunsSource } from './source.js'
import { newTerminalId, terminalKey } from './workspace.js'

const REPLAY_MAX_CHARS = 256 * 1024

interface PlainTerminal {
  readonly summary: TerminalSummary
  readonly pty: Pty
  replay: string
  readonly sinks: Map<number, RunSink>
  detachPty: () => void
}

export function createPlainTerminals(deps: {
  readonly spawnPty: SpawnPty

  readonly env: () => Record<string, string>
}) {
  const terminals = new Map<SessionKey, PlainTerminal>()

  function end(key: SessionKey): void {
    const terminal = terminals.get(key)
    if (!terminal) return
    terminals.delete(key)
    terminal.detachPty()
    const sinks = [...terminal.sinks.values()]
    terminal.sinks.clear()
    for (const sink of sinks) sink.status(key, 'disconnected')
  }

  return {
    has: (key: SessionKey) => terminals.has(key),

    pid: (key: SessionKey): number | null => terminals.get(key)?.pty.pid ?? null,

    list: (): TerminalSummary[] => [...terminals.values()].map((t) => t.summary),

    closeWhere(match: (summary: TerminalSummary) => boolean): void {
      for (const terminal of [...terminals.values()]) {
        if (!match(terminal.summary)) continue
        terminal.pty.kill()
        end(terminal.summary.key)
      }
    },

    open(source: RunsSource, folder: string, size: TermSize): TerminalSummary {
      const id = newTerminalId()
      const key = terminalKey(source, id)
      const { file, args, cwd } = source.plainShell(folder)
      const pty = deps.spawnPty(file, args, {
        name: 'xterm-256color',
        cols: size.cols,
        rows: size.rows,
        env: deps.env(),
        ...(cwd ? { cwd } : {}),
      })
      const shown = cwd ?? folder
      const summary: TerminalSummary = {
        key,
        location: source.location.id,
        name: posix.basename(shown) || shown,
        cwd: shown,
        persistent: false,
      }
      const terminal: PlainTerminal = {
        summary,
        pty,
        replay: '',
        sinks: new Map(),
        detachPty: () => undefined,
      }
      terminals.set(key, terminal)
      const data = pty.onData((chunk) => {
        terminal.replay = (terminal.replay + chunk).slice(-REPLAY_MAX_CHARS)
        for (const sink of terminal.sinks.values()) sink.data(key, chunk)
      })
      const exit = pty.onExit(() => {
        end(key)
      })
      terminal.detachPty = () => {
        data.dispose()
        exit.dispose()
      }
      return summary
    },

    attach(sink: RunSink, key: SessionKey): boolean {
      const terminal = terminals.get(key)
      if (!terminal) return false
      terminal.sinks.set(sink.id, sink)
      if (terminal.replay) sink.data(key, terminal.replay)
      return true
    },

    detach(sinkId: number, key: SessionKey): void {
      terminals.get(key)?.sinks.delete(sinkId)
    },

    detachAll(sinkId: number): void {
      for (const terminal of terminals.values()) terminal.sinks.delete(sinkId)
    },

    input(key: SessionKey, data: string): void {
      terminals.get(key)?.pty.write(data)
    },

    resize(key: SessionKey, size: TermSize): void {
      terminals.get(key)?.pty.resize(size.cols, size.rows)
    },

    close(key: SessionKey): boolean {
      const terminal = terminals.get(key)
      if (!terminal) return false
      terminal.pty.kill()
      end(key)
      return true
    },

    dispose(): void {
      for (const terminal of terminals.values()) {
        terminal.detachPty()
        terminal.pty.kill()
      }
      terminals.clear()
    },
  }
}

export type PlainTerminals = ReturnType<typeof createPlainTerminals>
