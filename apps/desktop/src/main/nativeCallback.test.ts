import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMainLog } from './log'
import {
  createUncaughtExceptionHandler,
  guardNativeCallback,
  nativeErrorReporter,
} from './nativeCallback'

const dirs: string[] = []

function tempLog() {
  const dir = mkdtempSync(join(tmpdir(), 'classify-native-callback-'))
  dirs.push(dir)
  return createMainLog({ dir, secrets: () => [] })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('createUncaughtExceptionHandler', () => {
  it('writes an uncaught exception and its stack to main.log', () => {
    const log = tempLog()
    const error = new Error('native callback exploded')
    createUncaughtExceptionHandler(log)(error)
    const text = readFileSync(log.file, 'utf8')
    expect(text).toContain('ERROR [app] uncaught exception: Error: native callback exploded')
    expect(text).toContain(' | at ')
  })
})

describe('guardNativeCallback', () => {
  it('logs a native callback that throws after close instead of letting it escape', () => {
    const log = tempLog()
    const report = nativeErrorReporter(log)
    const wrapped = guardNativeCallback(
      'fake native event',
      () => {
        throw new Error('channel already closed')
      },
      report,
    )
    let closed = false
    const addon = {
      emit: () => {
        if (!closed) return
        wrapped()
      },
    }
    closed = true
    expect(() => addon.emit()).not.toThrow()
    const text = readFileSync(log.file, 'utf8')
    expect(text).toContain(
      'ERROR [native] fake native event callback failed: Error: channel already closed',
    )
    expect(text).toContain(' | at ')
  })
})
