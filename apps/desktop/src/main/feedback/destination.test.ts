import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackVersions } from '../../shared/feedback'
import { githubIssueDestination, type FeedbackBundle } from './destination'

const versions: FeedbackVersions = {
  app: '20261207.1.0',
  build: 'abc1234',
  platform: 'linux-x64',
  server: null,
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

const bundle: FeedbackBundle = {
  text: 'The chat stopped scrolling',
  versions,
  logs: [
    { name: 'main.log', text: '2026-12-10T09:59:00.000Z INFO  [app] start' },
    { name: 'daemon.log', text: 'daemon ready' },
  ],
  screenshot: png,
}

let downloads = ''

afterEach(() => {
  if (downloads) rmSync(downloads, { recursive: true, force: true })
  downloads = ''
})

function setup() {
  downloads = mkdtempSync(join(tmpdir(), 'classify-feedback-downloads-'))
  const showFolder = vi.fn()
  const openExternal = vi.fn(async (_url: string) => undefined)
  const destination = githubIssueDestination({
    downloads,
    now: () => new Date(2026, 11, 10, 9, 30, 5),
    showFolder,
    openExternal,
  })
  return { destination, showFolder, openExternal }
}

describe('githubIssueDestination', () => {
  it('saves the text, the logs, and the screenshot in a new folder in Downloads', async () => {
    const { destination } = setup()
    const result = await destination.deliver(bundle)
    const folder = join(downloads, 'Classify feedback 2026-12-10 09.30.05')
    expect(result).toEqual({ ok: true, folder })
    expect(readdirSync(folder).sort()).toEqual([
      'daemon.log',
      'feedback.txt',
      'main.log',
      'screenshot.png',
    ])
    const text = readFileSync(join(folder, 'feedback.txt'), 'utf8')
    expect(text).toContain('The chat stopped scrolling')
    expect(text).toContain('App: 20261207.1.0 (build abc1234)')
    expect(text).toContain('Server: unknown')
    expect(readFileSync(join(folder, 'main.log'), 'utf8')).toBe(
      '2026-12-10T09:59:00.000Z INFO  [app] start\n',
    )
    expect(readFileSync(join(folder, 'screenshot.png')).equals(png)).toBe(true)
  })

  it('shows the folder and opens a prefilled issue that names the saved files', async () => {
    const { destination, showFolder, openExternal } = setup()
    await destination.deliver(bundle)
    const folder = join(downloads, 'Classify feedback 2026-12-10 09.30.05')
    expect(showFolder).toHaveBeenCalledWith(folder)
    const url = new URL(openExternal.mock.calls[0]?.[0] ?? '')
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/chaeyn/classify/issues/new')
    expect(url.searchParams.get('title')).toBe('The chat stopped scrolling')
    const body = url.searchParams.get('body') ?? ''
    expect(body).toContain('Classify feedback 2026-12-10 09.30.05')
    expect(body).toContain('feedback.txt, main.log, daemon.log, screenshot.png')
    expect(body).not.toContain(downloads)
  })

  it('saves only the text when the logs and the screenshot were left out', async () => {
    const { destination, openExternal } = setup()
    const result = await destination.deliver({ ...bundle, logs: [], screenshot: null })
    expect(result.ok).toBe(true)
    const folder = join(downloads, 'Classify feedback 2026-12-10 09.30.05')
    expect(readdirSync(folder)).toEqual(['feedback.txt'])
    const body = new URL(openExternal.mock.calls[0]?.[0] ?? '').searchParams.get('body') ?? ''
    expect(body).not.toContain('screenshot.png')
    expect(body).not.toContain('main.log')
  })

  it('reports a folder it cannot write and opens nothing', async () => {
    const { showFolder, openExternal } = setup()
    const blocked = join(downloads, 'not-a-folder')
    writeFileSync(blocked, '')
    const destination = githubIssueDestination({
      downloads: blocked,
      now: () => new Date(2026, 11, 10, 9, 30, 5),
      showFolder,
      openExternal,
    })
    const result = await destination.deliver(bundle)
    expect(result.ok).toBe(false)
    expect(showFolder).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })
})
