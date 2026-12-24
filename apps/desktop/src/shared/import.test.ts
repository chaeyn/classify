import { describe, expect, it } from 'vitest'
import type { DeviceChoice } from './server-devices'
import {
  IMPORT_COMPUTER,
  importNeedsBot,
  importPathLabel,
  importPlaces,
  importProgressLine,
  parseImportRunRequest,
} from './import'

const choice = (patch: Pick<DeviceChoice, 'id' | 'kind' | 'name'> & { self?: boolean }) => ({
  self: false,
  ...patch,
})

describe('import places', () => {
  it("adds This computer when this app's machine runs no Classify Server", () => {
    const places = importPlaces(
      [
        choice({ id: 'dev-primary', kind: 'primary', name: 'Home server' }),
        choice({ id: 'dev-gpu', kind: 'ssh', name: 'GPU box' }),
      ],
      'darwin',
    )
    expect(places).toEqual([
      { id: 'dev-primary', label: 'Home server' },
      { id: 'dev-gpu', label: 'GPU box' },
      { id: IMPORT_COMPUTER, label: 'This computer' },
    ])
  })

  it("names this app's machine This Mac and offers no second place for it", () => {
    const places = importPlaces(
      [
        choice({ id: 'dev-primary', kind: 'primary', name: 'Home server' }),
        choice({ id: 'dev-studio', kind: 'joined', name: 'Studio', self: true }),
      ],
      'darwin',
    )
    expect(places).toEqual([
      { id: 'dev-primary', label: 'Home server' },
      { id: 'dev-studio', label: 'This Mac' },
    ])
  })

  it('requires a bot for Claude Code and Codex only', () => {
    expect(importNeedsBot('claude-code')).toBe(true)
    expect(importNeedsBot('codex')).toBe(true)
    expect(importNeedsBot('grok-bot')).toBe(false)
  })

  it('formats the progress line', () => {
    expect(importProgressLine('staging', 2, 10)).toBe('Staging 2 of 10')
    expect(importProgressLine('reading', 1, 1)).toBe('Reading 1 of 1')
    expect(importProgressLine('writing', 4, 40)).toBe('Writing 4 of 40')
  })

  it('shows a file name, not a directory', () => {
    expect(importPathLabel('/tmp/demo/classify-from-grok-bot.zip')).toBe(
      'classify-from-grok-bot.zip',
    )
  })

  it('rejects a request that is not an import', () => {
    expect(parseImportRunRequest(null)).toBeNull()
    expect(
      parseImportRunRequest({
        source: 'codex',
        place: { kind: 'computer' },
        bot: 'bot-test',
        exportPath: null,
        bundlePath: null,
        dataPath: null,
        dryRun: true,
      }),
    ).toMatchObject({ source: 'codex', dryRun: true })
  })
})
