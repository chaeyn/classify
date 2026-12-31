import { afterEach, describe, expect, it } from 'vitest'
import type { StepStatus } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { isIconName } from './icons'
import { kindIcon, presentStep, presentStepSummary, stepKindOf } from './stepLabel'

const step = (
  tool: string,
  title: string,
  input: string | null = null,
  status: StepStatus = 'running',
) => presentStep({ tool, title, input, status })

describe('presentStep', () => {
  it('keeps routing keys out of bot message labels', () => {
    const raw = 'Session Send session agent:example:main, timeout 90'
    expect(step('sessions_send', raw).label).toBe('Sending a message to a bot')
    expect(step('sessions_send', raw, null, 'done').label).toBe('Sent a message to a bot')
  })

  it('words a raw connector id used as the title', () => {
    expect(step('gmail/work', 'gmail/work send_message').label).toBe('Gmail (work): send message')
  })

  it('labels a search from its query and ignores raw output', () => {
    expect(step('web_search', 'https://example.com/issues/1', '{"query":"venue notes"}')).toEqual({
      icon: 'globe',
      label: 'Searching "venue notes"',
    })
    expect(step('search', '1 PNG image data, 640 x 480', '{"q":"offsite venue"}').label).toBe(
      'Searching "offsite venue"',
    )
  })

  it('keeps a human title when the input is not arguments', () => {
    expect(step('exec', 'Exec ls notes', 'ls notes')).toEqual({
      icon: 'terminal',
      label: 'Running a command',
      detail: 'ls notes',
    })
    expect(step('web_search', 'Web search benchmarks', null).label).toBe('Web search benchmarks')
    expect(step('bash', 'Bash npm test', null, 'done')).toEqual({
      icon: 'terminal',
      label: 'Ran a command',
      detail: 'npm test',
    })
  })

  it('uses localized command labels and prefers the description the model gave', () => {
    expect(step('shell', 'artifact-utf8 0', '{"command":"rg -n venue notes"}')).toEqual({
      icon: 'terminal',
      label: 'Running a command',
      detail: 'rg -n venue notes',
    })
    expect(
      step(
        'shell',
        'artifact-utf8 0',
        '{"command":"rg -n venue notes","description":"Checking open tabs"}',
      ),
    ).toEqual({
      icon: 'terminal',
      label: 'Checking open tabs',
      detail: 'rg -n venue notes',
    })
    expect(step('process', 'Process poll p1', '{"action":"poll","sessionId":"p1"}')).toEqual({
      icon: 'terminal',
      label: 'Check command status',
    })
    expect(step('exec', 'Exit code 1', null, 'error')).toEqual({
      icon: 'terminal',
      label: 'Ran a command',
    })
  })

  it('uses running and settled command labels while keeping the command in the detail', () => {
    const input = '{"command":"printf ok"}'
    expect(step('shell', 'Shell', input, 'running')).toEqual({
      icon: 'terminal',
      label: 'Running a command',
      detail: 'printf ok',
    })
    expect(step('shell', 'Shell', input, 'done')).toEqual({
      icon: 'terminal',
      label: 'Ran a command',
      detail: 'printf ok',
    })
    expect(step('shell', 'Shell', input, 'error').label).toBe('Ran a command')
    expect(step('exec', 'Exit code 1', null, 'error').label).toBe('Ran a command')
  })

  it('uses purpose as the label when the server supplied one', () => {
    expect(
      presentStep({
        tool: 'shell',
        title: 'artifact-utf8 0',
        input: '{"command":"rg -n venue notes"}',
        status: 'done',
        kind: 'shell',
        purpose: 'Check venue notes',
      }),
    ).toEqual({ icon: 'terminal', label: 'Check venue notes' })
  })

  it('names files, history, memory, connectors, skills, and workers from arguments', () => {
    expect(step('read', '1 PNG image data, 640 x 480', '{"path":"notes/offsite.md"}')).toEqual({
      icon: 'file',
      label: 'Reading offsite.md',
    })
    expect(step('read', 'skill', '{"path":"skill:brief"}')).toEqual({
      icon: 'sparkles',
      label: 'Using skill brief',
    })
    expect(
      presentStep({
        tool: 'read',
        title: 'skill',
        input: '{"path":"skill:brief"}',
        status: 'done',
      }),
    ).toEqual({ icon: 'sparkles', label: 'Used skill brief' })
    expect(
      presentStep({
        tool: 'Skill',
        title: 'Skill',
        input: '{"skill":"ui-audit"}',
        status: 'done',
      }),
    ).toEqual({ icon: 'sparkles', label: 'Used skill ui-audit' })
    expect(step('write', '/tmp/note.md', '{"path":"notes/plan.md"}').label).toBe('Writing plan.md')
    expect(step('edit', 'edited', '{"file_path":"notes/plan.md"}').label).toBe('Editing plan.md')
    expect(step('history', '/notes/log', '{"query":"VPS"}')).toEqual({
      icon: 'search',
      label: 'Searching history for "VPS"',
    })
    expect(step('memory_search', 'memory', '{"query":"offsite"}')).toEqual({
      icon: 'chip',
      label: 'Searching memory for "offsite"',
    })
    expect(
      step('connector_call', 'ok', '{"connection":"calendar/work","tool":"list_events"}'),
    ).toEqual({ icon: 'bolt', label: 'Calendar (work): list events' })
    expect(step('worker', 'Started Worker', '{"title":"Price check"}')).toEqual({
      icon: 'subagents',
      label: 'Started Worker Price check',
    })
  })

  it('treats a JSON summary as arguments when the arguments field is empty', () => {
    expect(step('search', '{"query":"venue notes"}', '{}').label).toBe('Searching "venue notes"')
    expect(step('mcp__calendar__list_events', 'raw', null)).toEqual({
      icon: 'bolt',
      label: 'Calendar: list events',
    })
    expect(step('web_fetch', 'page', '{"url":"https://example.com/notes"}').label).toBe(
      'Reading example.com/notes',
    )
    expect(step('browser', 'tabs', '{"action":"list_tabs"}').label).toBe('Checking open tabs')
  })

  it('clips a long query inside the quotes and never uses a long blob as the title', () => {
    const query = 'a'.repeat(80)
    expect(step('search', 'notes', JSON.stringify({ query })).label).toBe(
      `Searching "${'a'.repeat(47)}…"`,
    )
    expect(step('read', 'x'.repeat(200), null).label).toBe('Reading a file')
    expect(
      step('sessions_history', 'Session History session agent:research:main, limit 15'),
    ).toEqual({
      icon: 'fileCode',
      label: 'Session History session agent:research:main, limit 15',
    })
  })
})

describe('presentStepSummary', () => {
  afterEach(() => setCurrentLanguage('en'))

  it('uses a localized action in place of an opaque command or connector identifier', () => {
    const shell = {
      tool: 'shell',
      title: 'Shell',
      input: '{"command":"printf ok","description":"Checking the console"}',
      status: 'running',
    } as const

    expect(presentStepSummary(shell).label).toBe('Running a command')
    setCurrentLanguage('ko')
    expect(presentStepSummary(shell).label).toBe('명령 실행 중')
    expect(presentStep(shell).label).toBe('Checking the console')
    expect(
      presentStepSummary({
        ...shell,
        tool: 'connector_search',
        input: '{"query":"calendar event lookup"}',
      }).label,
    ).toBe('Connector 검색 중')
    expect(
      presentStepSummary({
        ...shell,
        tool: 'connector_call',
        input: '{"tool":"search_events","connection":"calendar"}',
      }).label,
    ).toBe('연결된 콘텐츠 검색 중')
    expect(presentStepSummary({ ...shell, tool: 'mcp__calendar__list_events' }).label).toBe(
      '연결된 콘텐츠 확인 중',
    )
  })

  it('names a structured search location and keeps the query in the detailed row', () => {
    const search = {
      tool: 'search',
      title: 'Search',
      input: '{"query":"review","path":"notes/guide.md"}',
      status: 'running',
    } as const

    setCurrentLanguage('ko')
    expect(presentStepSummary(search)).toEqual({ icon: 'search', label: 'guide.md에서 검색 중' })
    expect(presentStepSummary({ ...search, status: 'done' }).label).toBe('guide.md에서 검색')
    expect(presentStep(search).label).toBe('"review" 검색 중')
  })

  it('keeps settled summaries neutral when a step has finished or failed', () => {
    setCurrentLanguage('ko')
    const shell = { tool: 'shell', title: 'Shell', input: '{"command":"printf ok"}' }
    expect(presentStepSummary({ ...shell, status: 'done' }).label).toBe('명령 실행')
    expect(presentStepSummary({ ...shell, status: 'error' }).label).toBe('명령 실행')
    expect(presentStep({ ...shell, status: 'error' }).label).toBe('명령 실행함')
  })

  it('uses purpose for the summary when present', () => {
    expect(
      presentStepSummary({
        tool: 'read',
        title: 'read',
        input: '{"path":"notes/plan.md"}',
        status: 'done',
        kind: 'read',
        purpose: 'Read the plan',
      }),
    ).toEqual({ icon: 'file', label: 'Read the plan' })
  })
})

describe('step kinds and icons', () => {
  it('derives a kind from provider-native tool names and arguments', () => {
    expect(stepKindOf({ tool: 'Bash', title: '', input: null })).toBe('shell')
    expect(stepKindOf({ tool: 'Edit', title: '', input: null })).toBe('edit')
    expect(stepKindOf({ tool: 'read_file', title: '', input: null })).toBe('read')
    expect(stepKindOf({ tool: 'Grep', title: '', input: null })).toBe('search')
    expect(stepKindOf({ tool: 'web_search', title: '', input: null })).toBe('web')
    expect(stepKindOf({ tool: 'mac_screenshot', title: '', input: null })).toBe('screen')
    expect(stepKindOf({ tool: 'Skill', title: '', input: '{"skill":"ui-audit"}' })).toBe('skill')
    expect(stepKindOf({ tool: 'read', title: '', input: '{"path":"skill:ui-audit"}' })).toBe(
      'skill',
    )
    expect(stepKindOf({ tool: 'mcp__calendar__list_events', title: '', input: null })).toBe(
      'connector',
    )
    expect(stepKindOf({ tool: 'worker', title: '', input: null })).toBe('worker')
    expect(stepKindOf({ tool: 'memory_get', title: '', input: null })).toBe('memory')
    expect(stepKindOf({ tool: 'unknown_tool', title: '', input: null })).toBe('other')
    expect(stepKindOf({ tool: 'read', title: '', input: null, kind: 'edit' })).toBe('edit')
  })

  it('gives each kind its own icon from the icon set', () => {
    const kinds = [
      'shell',
      'edit',
      'read',
      'search',
      'web',
      'screen',
      'skill',
      'connector',
      'worker',
      'memory',
      'other',
    ] as const
    const icons = kinds.map((kind) => kindIcon(kind))
    expect(new Set(icons).size).toBe(kinds.length)
    for (const icon of icons) expect(isIconName(icon)).toBe(true)
  })

  it('names only icons the icon set draws', () => {
    for (const tool of [
      'shell',
      'exec',
      'grep',
      'connector_search',
      'connector_call',
      'history',
      'memory_search',
      'read',
      'write',
      'edit',
      'web_fetch',
      'browser',
      'worker',
      'mcp__maru__shell',
      'unknown_tool',
    ]) {
      expect(isIconName(step(tool, '').icon), tool).toBe(true)
    }
  })

  it('does not accept a name the icon set lacks', () => {
    expect(isIconName('notAnIcon')).toBe(false)
    expect(isIconName('toString')).toBe(false)
  })
})
