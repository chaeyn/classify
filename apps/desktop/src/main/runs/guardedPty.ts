import type { Pty } from '@chaeyn/classify-runner'
import { guardNativeCallback, type NativeErrorReporter } from '../nativeCallback'

export function guardPty(pty: Pty, report: NativeErrorReporter): Pty {
  return {
    get pid() {
      return pty.pid
    },
    onData(listener) {
      return pty.onData(guardNativeCallback('pty data', listener, report))
    },
    onExit(listener) {
      return pty.onExit(guardNativeCallback('pty exit', listener, report))
    },
    write(data) {
      pty.write(data)
    },
    resize(columns, rows) {
      pty.resize(columns, rows)
    },
    kill(signal) {
      pty.kill(signal)
    },
  }
}
