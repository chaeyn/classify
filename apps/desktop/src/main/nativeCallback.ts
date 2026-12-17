import type { MainLog } from './log'

export type NativeErrorLog = Pick<MainLog, 'error'>
export type NativeErrorReporter = (label: string, error: unknown) => void

export function errorStack(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return (error.stack ?? `${error.name}: ${error.message}`).replace(/\s*\n\s*/g, ' | ').trim()
}

export function nativeErrorReporter(log: NativeErrorLog): NativeErrorReporter {
  return (label, error) => {
    log.error('native', `${label} callback failed: ${errorStack(error)}`)
  }
}

export function guardNativeCallback<Args extends unknown[]>(
  label: string,
  listener: (...args: Args) => void,
  report: NativeErrorReporter,
): (...args: Args) => void {
  return (...args) => {
    try {
      listener(...args)
    } catch (error) {
      report(label, error)
    }
  }
}

export function createUncaughtExceptionHandler(
  log: NativeErrorLog,
): (error: unknown) => void {
  return (error) => {
    log.error('app', `uncaught exception: ${errorStack(error)}`)
  }
}
