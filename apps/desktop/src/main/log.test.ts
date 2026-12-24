import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMainLog, redact } from './log'

const dirs: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-log-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('redact', () => {
  it('removes known secret values wherever they appear', () => {
    expect(redact('sent token abc123secret to the server', ['abc123secret'])).toBe(
      'sent token <redacted> to the server',
    )
  })

  it('removes credential-looking headers and fields even when the value is unknown', () => {
    const line =
      'headers {"CF-Access-Client-Secret":"s3cr3t","cf-access-client-id":"id.access"} Authorization: Bearer abc.def token=xyz'
    const out = redact(line, [])
    expect(out).not.toMatch(/s3cr3t|id\.access|abc\.def|xyz/)
    expect(out).toContain('CF-Access-Client-Secret')
  })

  it('ignores empty and very short secrets so it never blanks ordinary text', () => {
    expect(redact('a b c', ['', 'a'])).toBe('a b c')
  })
})

describe('createMainLog', () => {
  it('appends timestamped lines under logs/main.log with secrets redacted', () => {
    const dir = tempDir()
    const log = createMainLog({
      dir: join(dir, 'logs'),
      secrets: () => ['tok-0123456789'],
      now: () => new Date('2026-11-15T12:00:00Z'),
    })
    log.info('connection', 'connecting with token tok-0123456789')
    log.error('connection', 'failed', new Error('getaddrinfo ENOTFOUND relay.example.com'))
    const text = readFileSync(join(dir, 'logs', 'main.log'), 'utf8')
    expect(text).toBe(
      [
        '2026-11-15T12:00:00.000Z INFO  [connection] connecting with token <redacted>',
        '2026-11-15T12:00:00.000Z ERROR [connection] failed: getaddrinfo ENOTFOUND relay.example.com',
        '',
      ].join('\n'),
    )
    expect(log.tail(1)).toEqual([
      '2026-11-15T12:00:00.000Z ERROR [connection] failed: getaddrinfo ENOTFOUND relay.example.com',
    ])
  })

  it('rotates to main.1.log once the file passes the size limit, keeping one old file', () => {
    const dir = tempDir()
    const log = createMainLog({ dir, maxBytes: 200, secrets: () => [] })
    for (let i = 0; i < 20; i++) log.info('test', `line ${String(i)} ${'x'.repeat(20)}`)
    expect(readdirSync(dir).sort()).toEqual(['main.1.log', 'main.log'])
    expect(readFileSync(join(dir, 'main.log'), 'utf8').length).toBeLessThanOrEqual(260)
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('line 19')
  })

  it('never throws when the directory cannot be written', () => {
    const blocker = join(tempDir(), 'not-a-dir')
    writeFileSync(blocker, '')
    const log = createMainLog({ dir: join(blocker, 'logs'), secrets: () => [] })
    expect(() => log.warn('test', 'still fine')).not.toThrow()
    expect(log.tail(5)).toEqual([])
  })
})
