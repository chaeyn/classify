import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readFeedbackLogs, recentLines } from './logs'

const now = new Date('2026-12-10T10:00:00.000Z')

function line(minutesAgo: number, text: string): string {
  return `${new Date(now.getTime() - minutesAgo * 60_000).toISOString()} INFO  [app] ${text}`
}

describe('recentLines', () => {
  it('keeps the lines from the last minutes and drops older ones', () => {
    const text = [
      line(45, 'old'),
      line(31, 'just outside'),
      line(29, 'inside'),
      line(1, 'new'),
    ].join('\n')
    expect(recentLines(text, now, 30, 400)).toEqual([line(29, 'inside'), line(1, 'new')])
  })

  it('keeps a line without a timestamp with the line before it', () => {
    const text = [
      line(40, 'old error'),
      '  at old stack',
      line(10, 'new error'),
      '  at new stack',
    ].join('\n')
    expect(recentLines(text, now, 30, 400)).toEqual([line(10, 'new error'), '  at new stack'])
  })

  it('drops lines without a timestamp before the first stamped line', () => {
    const text = ['  at cut stack', line(5, 'after')].join('\n')
    expect(recentLines(text, now, 30, 400)).toEqual([line(5, 'after')])
  })

  it('keeps only the newest lines past the limit', () => {
    const text = [line(3, 'a'), line(2, 'b'), line(1, 'c')].join('\n')
    expect(recentLines(text, now, 30, 2)).toEqual([line(2, 'b'), line(1, 'c')])
  })

  it('returns nothing for an empty file', () => {
    expect(recentLines('', now, 30, 400)).toEqual([])
  })
})

describe('readFeedbackLogs', () => {
  let dir = ''

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  function setup() {
    dir = mkdtempSync(join(tmpdir(), 'classify-feedback-logs-'))
    return {
      mainDir: dir,
      daemonFile: join(dir, 'maru-home', 'logs', 'daemon.log'),
      now,
      redact: (text: string) => text.replaceAll('test-box', '<host>'),
    }
  }

  it('reads the rotated log before the current one and redacts both', async () => {
    const files = setup()
    writeFileSync(
      join(dir, 'main.1.log'),
      `${line(50, 'too old')}\n${line(20, 'rotated on test-box')}\n`,
    )
    writeFileSync(join(dir, 'main.log'), `${line(5, 'current')}\n`)
    await expect(readFeedbackLogs(files)).resolves.toEqual([
      { name: 'main.log', text: `${line(20, 'rotated on <host>')}\n${line(5, 'current')}` },
    ])
  })

  it('adds the last 200 lines of daemon.log when it exists', async () => {
    const files = setup()
    writeFileSync(join(dir, 'main.log'), `${line(5, 'current')}\n`)
    mkdirSync(join(dir, 'maru-home', 'logs'), { recursive: true })
    const daemon = Array.from({ length: 250 }, (_, index) => `daemon line ${index + 1} on test-box`)
    writeFileSync(files.daemonFile, `${daemon.join('\n')}\n`)
    const logs = await readFeedbackLogs(files)
    const daemonLog = logs.find((log) => log.name === 'daemon.log')
    const lines = daemonLog?.text.split('\n') ?? []
    expect(lines).toHaveLength(200)
    expect(lines[0]).toBe('daemon line 51 on <host>')
    expect(lines.at(-1)).toBe('daemon line 250 on <host>')
  })

  it('leaves out a log with nothing to send', async () => {
    const files = setup()
    writeFileSync(join(dir, 'main.log'), `${line(90, 'long ago')}\n`)
    await expect(readFeedbackLogs(files)).resolves.toEqual([])
  })
})
