import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MANIFEST_DEFAULT_CHAT,
  compactModelName,
  displayModelName,
  modelIdName,
  shownEffort,
  shownModelRef,
} from './chat-default'

describe('chat default', () => {
  it('matches the shipped catalog default', () => {
    const file = new URL('../../../../catalog/models.json', import.meta.url)
    const json = JSON.parse(readFileSync(file, 'utf8')) as {
      defaultChat: string
      efforts: Record<string, string[]>
      providers: { claude: { slug: string; name: string }[] }
    }
    const model = json.providers.claude.find((item) => item.slug === json.defaultChat)
    expect(MANIFEST_DEFAULT_CHAT).toEqual({
      slug: 'claude-opus-5-6',
      name: 'Claude Opus 5.6',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(json.defaultChat).toBe(MANIFEST_DEFAULT_CHAT.slug)
    expect(model?.name).toBe(MANIFEST_DEFAULT_CHAT.name)
    expect(json.efforts[json.defaultChat]).toEqual([...MANIFEST_DEFAULT_CHAT.efforts])
  })

  it('shortens a Claude name and keeps every other name', () => {
    expect(compactModelName('Claude Opus 5.5')).toBe('Opus 5.5')
    expect(compactModelName('Claude Sonnet')).toBe('Sonnet')
    expect(compactModelName('GPT-5')).toBe('GPT-5')
    expect(compactModelName('  Claude Haiku 5.5  ')).toBe('Haiku 5.5')
  })

  it('hyphenates numeric GPT names and preserves existing model names', () => {
    expect(displayModelName('GPT 5.6 Luna')).toBe('GPT-5.6 Luna')
    expect(displayModelName('GPT 6 Sol')).toBe('GPT-6 Sol')
    expect(displayModelName('GPT-5')).toBe('GPT-5')
    expect(displayModelName('Claude Opus 5.5')).toBe('Claude Opus 5.5')
  })

  it('picks the override, then the bot, then the manifest model, then the only model', () => {
    const models = [
      { ref: 'anthropic/claude-opus-5-6', unavailable: null },
      { ref: 'anthropic/claude-sonnet-5-6', unavailable: null },
      { ref: 'plan/gpt-5', unavailable: 'signed out' },
    ]
    expect(shownModelRef('plan/gpt-5', 'anthropic/claude-opus-5-6', models)).toBe('plan/gpt-5')
    expect(shownModelRef(null, 'anthropic/claude-sonnet-5-6', models)).toBe(
      'anthropic/claude-sonnet-5-6',
    )
    expect(shownModelRef(null, null, models)).toBe('anthropic/claude-opus-5-6')
    expect(
      shownModelRef(null, null, [
        { ref: 'work/claude-sonnet', unavailable: null },
        { ref: 'plan/gpt-5', unavailable: null },
      ]),
    ).toBeNull()
    expect(
      shownModelRef(null, null, [
        { ref: 'work/claude-sonnet', unavailable: null },
        { ref: 'plan/gpt-5', unavailable: 'signed out' },
      ]),
    ).toBe('work/claude-sonnet')
  })

  it('shows a stored effort, otherwise medium or the closest listed level', () => {
    expect(shownEffort('high', 'low', ['low', 'medium'])).toBe('high')
    expect(shownEffort(null, 'low', ['low', 'high'])).toBe('low')
    expect(shownEffort(null, null, ['low', 'medium', 'high'])).toBe('medium')
    expect(shownEffort(null, null, [])).toBe('medium')
    expect(shownEffort(null, null, ['low', 'high'])).toBe('low')
  })
})

describe('modelIdName', () => {
  it('turns a model id into its display name', () => {
    expect(modelIdName('claude-opus-5-5')).toBe('Claude Opus 5.5')
    expect(modelIdName('claude-opus-5-6')).toBe('Claude Opus 5.6')
    expect(modelIdName('claude-sonnet-5')).toBe('Claude Sonnet 5')
    expect(modelIdName('gpt-5.1')).toBe('GPT-5.1')
    expect(modelIdName('local-model')).toBe('local-model')
  })
})
