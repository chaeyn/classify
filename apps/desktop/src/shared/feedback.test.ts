import { describe, expect, it } from 'vitest'
import { feedbackIssueUrl, feedbackVersionLines, type FeedbackVersions } from './feedback'

const versions: FeedbackVersions = {
  app: '20261207.1.0',
  build: 'abc1234',
  platform: 'darwin-arm64',
  server: '20261205.2.0',
}

const files = ['feedback.txt', 'main.log', 'screenshot.png']
const folder = 'Classify feedback 2026-12-10 09.30.05'

function parts(url: string) {
  const parsed = new URL(url)
  return {
    base: `${parsed.origin}${parsed.pathname}`,
    title: parsed.searchParams.get('title'),
    body: parsed.searchParams.get('body') ?? '',
  }
}

describe('feedbackVersionLines', () => {
  it('names the app, build, platform, and server version', () => {
    expect(feedbackVersionLines(versions)).toEqual([
      'App: 20261207.1.0 (build abc1234)',
      'Platform: darwin-arm64',
      'Server: 20261205.2.0',
    ])
  })

  it('says the server version is unknown when no server answered', () => {
    expect(feedbackVersionLines({ ...versions, server: null })).toContain('Server: unknown')
  })
})

describe('feedbackIssueUrl', () => {
  it('opens a new issue in the Classify repository', () => {
    const url = feedbackIssueUrl({ text: 'Sidebar froze', versions, files, folder })
    expect(parts(url).base).toBe('https://github.com/chaeyn/classify/issues/new')
  })

  it('takes the title from the first line of the text', () => {
    const url = feedbackIssueUrl({
      text: '\n  The chat stopped scrolling  \nIt happened after I opened a terminal.',
      versions,
      files,
      folder,
    })
    expect(parts(url).title).toBe('The chat stopped scrolling')
  })

  it('clips a long first line in the title', () => {
    const url = feedbackIssueUrl({ text: 'a'.repeat(200), versions, files, folder })
    const title = parts(url).title ?? ''
    expect(title.length).toBeLessThanOrEqual(80)
    expect(title.endsWith('…')).toBe(true)
  })

  it('puts the text, the versions, and the saved files in the body', () => {
    const url = feedbackIssueUrl({
      text: 'The chat stopped scrolling\nIt happened after I opened a terminal.',
      versions,
      files,
      folder,
    })
    const body = parts(url).body
    expect(body).toContain('The chat stopped scrolling\nIt happened after I opened a terminal.')
    for (const line of feedbackVersionLines(versions)) expect(body).toContain(line)
    expect(body).toContain(folder)
    for (const file of files) expect(body).toContain(file)
    expect(body).toMatch(/drag/i)
  })

  it('keeps the URL well under 8 KB and still names the files when the text is long', () => {
    const text = `첫 줄\n${'한국어 피드백 문장이 아주 길게 이어져요. '.repeat(400)}`
    const url = feedbackIssueUrl({ text, versions, files, folder })
    expect(url.length).toBeLessThanOrEqual(6000)
    const body = parts(url).body
    expect(body.startsWith('첫 줄\n한국어')).toBe(true)
    expect(body).toContain('…')
    expect(body).toContain(folder)
    expect(body).toContain('screenshot.png')
  })
})
