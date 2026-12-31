// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_MARK_PATHS } from '../app-mark-paths'
import { providerMarkId, PROVIDER_MARK_IDS } from '../provider-mark-paths'
import { AppMark } from './app-mark'
import { parseMark } from './parse-mark'
import { ProviderMark } from './provider-mark'

const vendor = join(__dirname, 'vendor')

function read(path: string): string {
  return readFileSync(join(vendor, path), 'utf8')
}

function files(dir: string): string[] {
  return readdirSync(join(vendor, dir)).filter((name) => name.endsWith('.svg'))
}

afterEach(() => {
  cleanup()
})

describe('vendored service marks', () => {
  it('keeps every provider mark and paints it with currentColor', () => {
    const names = files('provider').map((name) => name.replace(/\.svg$/, ''))
    expect(names.sort()).toEqual([...PROVIDER_MARK_IDS].sort())
    for (const id of PROVIDER_MARK_IDS) {
      const svg = read(`provider/${id}.svg`)
      const mark = parseMark(svg)
      expect(svg).not.toMatch(/<(?:image|use)\b|xlink:href=|href="https?:/)
      expect(mark.fill).toBe('currentColor')
      expect(mark.paths.length).toBeGreaterThan(0)
    }
  })

  it('uses the published geometry for each agent', () => {
    expect(read('provider/claude.svg')).toContain('m4.7144 15.9555')
    expect(read('provider/openai.svg')).toContain('M22.2819 9.8211')
    expect(read('provider/codex.svg')).toContain('M8.086.457')
    expect(read('provider/grok-build.svg')).toContain('M11.503.131')
    expect(read('provider/gemini.svg')).toContain('M11.04 19.32')
    expect(read('provider/github.svg')).toContain('M23.922 16.997')
    expect(read('provider/grok.svg')).toContain('fill-rule="evenodd"')
    expect(read('provider/kiro.svg')).toContain('M4.594 6.677')
    expect(read('provider/auggie.svg')).toContain('M78.844 464.762')
    expect(read('provider/qwen.svg')).toContain('M19.713 2.825h-5.907')
    expect(read('provider/opencode.svg')).toContain('M16 6H8v12h8V6zm4 16H4V2h16v20z')
    expect(read('provider/pi.svg')).toContain('M1 1h16.5v11H12v5.5H6.5V23H1V1z')
    expect(providerMarkId('codex')).toBe('codex')
    expect(providerMarkId('chatgpt')).toBe('openai')
    expect(providerMarkId('openai')).toBe('openai')
    expect(providerMarkId('copilot')).toBe('github')
    expect(providerMarkId('antigravity')).toBe('gemini')
    expect(providerMarkId('xai')).toBe('grok')
    expect(providerMarkId('grok')).toBe('grok-build')
    expect(providerMarkId('auggie')).toBe('auggie')
    expect(providerMarkId('qwen')).toBe('qwen')
    expect(providerMarkId('opencode')).toBe('opencode')
    expect(providerMarkId('pi')).toBe('pi')
    expect(providerMarkId('google')).toBe('google')
  })

  it('keeps catalogue logos in their brand colour and off the network', () => {
    const names = files('apps').map((name) => name.replace(/\.svg$/, ''))
    expect(names.sort()).toEqual(
      [
        'apple',
        'cloudflare',
        'figma',
        'flow',
        'github',
        'gmail',
        'google',
        'google-calendar',
        'google-docs',
        'google-drive',
        'google-sheets',
        'google-slides',
        'icloud',
        'notion',
        'slack',
      ].sort(),
    )
    expect(read('apps/gmail.svg')).toContain('fill="#ea4335"')
    expect(read('apps/gmail.svg')).toContain('fill="#4285f4"')
    expect(read('apps/google-calendar.svg')).toContain('fill="#1A73E8"')
    expect(read('apps/google-drive.svg')).toContain('fill="#0066da"')
    expect(read('apps/google-drive.svg')).toContain('fill="#ffba00"')
    expect(read('apps/google-docs.svg')).toContain('fill="#3086F6"')
    expect(read('apps/google-docs.svg')).toContain('fill="#0C67D6"')
    expect(read('apps/google-sheets.svg')).toContain('fill="#188038"')
    expect(read('apps/google-sheets.svg')).toContain('fill="#34a853"')
    expect(read('apps/google-slides.svg')).toContain('fill="#F8BF08"')
    expect(read('apps/google-slides.svg')).toContain('fill="#F59307"')
    expect(read('apps/slack.svg')).toContain('fill="#E01E5A"')
    expect(read('apps/slack.svg')).toContain('fill="#36C5F0"')
    expect(read('apps/figma.svg')).toContain('fill="#FF3737"')
    expect(read('apps/figma.svg')).toContain('fill="#00B6FF"')
    expect(read('apps/figma.svg')).toContain('M312 840C312 784.772')
    expect(read('apps/flow.svg')).toContain('fill="rgb(95,73,219)"')
    expect(read('apps/flow.svg')).toContain('M 17.119 0 L 6.835 0')
    expect(read('apps/cloudflare.svg')).toContain('fill="#F38020"')
    expect(read('apps/github.svg')).toContain('fill="#181717"')
    expect(read('apps/notion.svg')).toContain('fill="#000"')
    expect(read('apps/notion.svg')).toContain('fill-rule="evenodd"')
    expect(read('apps/icloud.svg')).toContain('fill="#3693F3"')
    expect(read('apps/icloud.svg')).toContain('M13.762 4.29a6.51 6.51')
    expect(read('apps/apple.svg')).toContain('fill="#000000"')
    expect(read('apps/apple.svg')).toContain('M12.152 6.896c-.948 0-2.415-1.078')
    expect(read('apps/google.svg')).toContain('fill="#4285F4"')
    expect(read('apps/google.svg')).toContain('M12.48 10.92v3.28h7.84')
    for (const name of names) {
      expect(read(`apps/${name}.svg`)).not.toMatch(/<(?:image|use)\b|xlink:href=|href="https?:/)
    }
  })

  it('draws a grey provider mark and a colour app logo', () => {
    render(createElement(ProviderMark, { id: 'claude' }))
    const agent = document.querySelector('svg.provider-mark')
    expect(agent?.getAttribute('fill')).toBe('currentColor')
    expect(agent?.querySelector('path')?.getAttribute('d')).toContain('m4.7144 15.9555')

    render(createElement(AppMark, { id: 'gmail' }))
    const app = document.querySelector('svg.app-mark-logo')
    expect(app?.getAttribute('fill')).toBeNull()
    expect(app?.querySelector('path')?.getAttribute('fill')).toBe('#4285f4')
    expect(app?.querySelector('path')?.getAttribute('d')).toContain('M58 108h14V74')
    const fills = [...(app?.querySelectorAll('path') ?? [])].map((path) =>
      path.getAttribute('fill'),
    )
    expect(fills).toEqual(['#4285f4', '#34a853', '#fbbc04', '#ea4335', '#c5221f'])

    render(createElement(AppMark, { id: 'notes' }))
    expect(document.querySelectorAll('svg.app-mark-logo')).toHaveLength(1)
    const notes = document.querySelector('svg.app-mark:not(.app-mark-logo)')
    expect(notes).not.toBeNull()
    const notesPaths = APP_MARK_PATHS.notes
    expect(notesPaths).toBeDefined()
    expect(notesPaths?.join(' ') ?? '').not.toContain('V6.2h3')
    expect(notes?.querySelectorAll('path').length).toBeGreaterThan(2)

    render(createElement(AppMark, { id: 'not-a-service' }))
    expect(document.querySelector('.app-mark-fallback')?.textContent).toBe('N')
  })

  it('draws the Apple logo for iPhone and the server icon for a custom connector', () => {
    render(createElement(AppMark, { id: 'iphone' }))
    expect(document.querySelector('svg.app-mark-logo path')?.getAttribute('d')).toContain(
      'M12.152 6.896',
    )
    cleanup()
    render(createElement(AppMark, { id: 'team-wiki', image: 'data:image/png;base64,iVBORw0KGgo=' }))
    expect(document.querySelector('img.app-mark')?.getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    )
    expect(document.querySelector('.app-mark-fallback')).toBeNull()
  })
})
