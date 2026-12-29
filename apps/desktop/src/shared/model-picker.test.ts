import { describe, expect, it } from 'vitest'
import {
  filterModelOptions,
  modelMatchesQuery,
  modelPickerRows,
  needsModelSetup,
  normalizeModelSearch,
} from './model-picker'
import type { ControlsView, ModelOption } from './session-settings'

function option(overrides: Partial<ModelOption>): ModelOption {
  return {
    ref: '@auto/claude-opus',
    name: 'Claude Opus',
    unavailable: null,
    thinkingLevels: [],
    thinkingDefault: null,
    ...overrides,
  }
}

const MODELS: ModelOption[] = [
  option({
    ref: '@auto/claude-opus-5-5',
    name: 'Claude Opus 5.5',
    short: 'Claude Opus 5.5',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    accountIdentity: 'person@example.com',
    status: 'current',
  }),
  option({
    ref: '@auto/claude-opus-4-6',
    name: 'Claude Opus 4.6',
    short: 'Claude Opus 4.6',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    accountIdentity: 'person@example.com',
    status: 'legacy',
  }),
  option({
    ref: '@auto/gpt-5',
    name: 'GPT-5',
    short: 'GPT-5',
    group: 'ChatGPT',
    provider: 'chatgpt',
    account: 'Work key',
    status: 'current',
  }),
]

describe('model search', () => {
  it('normalizes case, width, and separators', () => {
    expect(normalizeModelSearch('  Claude–Opus  ')).toBe('claude–opus')
    expect(normalizeModelSearch('  CLAUDE-Opus_5.5/Pro ·Big  ')).toBe('claude opus 5 5 pro big')
    expect(normalizeModelSearch('ＧＰＴ－５')).toBe('gpt 5')
    expect(normalizeModelSearch('   ')).toBe('')
  })

  it('matches name, id, group, provider, account, and identity by any separator', () => {
    const model = MODELS[0] as ModelOption
    expect(modelMatchesQuery(model, '')).toBe(true)
    expect(modelMatchesQuery(model, '   ')).toBe(true)
    expect(modelMatchesQuery(model, 'opus 5.5')).toBe(true)
    expect(modelMatchesQuery(model, 'claudeopus55')).toBe(true)
    expect(modelMatchesQuery(model, 'CLAUDE-OPUS-5-5')).toBe(true)
    expect(modelMatchesQuery(model, 'claude-opus-5-5')).toBe(true)
    expect(modelMatchesQuery(model, 'person@example.com')).toBe(true)
    expect(modelMatchesQuery(model, 'claude pro')).toBe(true)
    expect(modelMatchesQuery(model, 'claude')).toBe(true)
    expect(modelMatchesQuery(model, 'gpt')).toBe(false)
    expect(
      modelMatchesQuery(
        option({
          contextWindow: 200000,
          thinkingLevels: [{ id: 'high', label: 'high' }],
        }),
        '200000',
      ),
    ).toBe(true)
    expect(
      modelMatchesQuery(
        option({
          contextWindow: 200000,
          thinkingLevels: [{ id: 'high', label: 'high' }],
        }),
        'high',
      ),
    ).toBe(true)
    expect(modelMatchesQuery(model, '200000')).toBe(false)
  })

  it('filters options in server order including legacy models', () => {
    expect(filterModelOptions(MODELS, 'claude').map((model) => model.ref)).toEqual([
      '@auto/claude-opus-5-5',
      '@auto/claude-opus-4-6',
    ])
    expect(filterModelOptions(MODELS, 'gpt-5').map((model) => model.ref)).toEqual(['@auto/gpt-5'])
    expect(filterModelOptions(MODELS, 'none')).toEqual([])
  })
})

describe('model picker rows', () => {
  it('folds legacy models under More models and keeps the selected legacy visible', () => {
    const collapsed = modelPickerRows(MODELS, {
      query: '',
      selected: null,
      openGroups: new Set(),
    })
    expect(
      collapsed.map((row) => (row.kind === 'older' ? `older:${row.count}` : row.model.ref)),
    ).toEqual(['@auto/claude-opus-5-5', 'older:1', '@auto/gpt-5'])
    const selected = modelPickerRows(MODELS, {
      query: '',
      selected: '@auto/claude-opus-4-6',
      openGroups: new Set(),
    })
    expect(
      selected.map((row) => (row.kind === 'older' ? `older:${row.open}` : row.model.ref)),
    ).toEqual(['@auto/claude-opus-5-5', '@auto/claude-opus-4-6', 'older:false', '@auto/gpt-5'])
    const open = modelPickerRows(MODELS, {
      query: '',
      selected: null,
      openGroups: new Set(['Claude']),
    })
    expect(open.map((row) => (row.kind === 'older' ? `older:${row.open}` : row.model.ref))).toEqual(
      ['@auto/claude-opus-5-5', '@auto/claude-opus-4-6', 'older:true', '@auto/gpt-5'],
    )
  })

  it('lists every matching model in order with no older row while searching', () => {
    const rows = modelPickerRows(MODELS, {
      query: 'claude',
      selected: null,
      openGroups: new Set(),
    })
    expect(rows.every((row) => row.kind === 'model')).toBe(true)
    expect(rows.map((row) => (row.kind === 'model' ? row.model.ref : ''))).toEqual([
      '@auto/claude-opus-5-5',
      '@auto/claude-opus-4-6',
    ])
  })
})

describe('needsModelSetup', () => {
  const view = (models: ModelOption[]): ControlsView => ({
    models,
    settings: { model: null, thinkingLevel: null, permissionMode: null },
    defaults: {
      model: null,
      thinkingLevel: null,
      thinkingLevels: [],
      permissionMode: null,
    },
  })

  it('is true without models or when every model is unavailable', () => {
    expect(needsModelSetup(null)).toBe(false)
    expect(needsModelSetup(view([]))).toBe(true)
    expect(
      needsModelSetup(
        view([option({ unavailable: 'Signed out' }), option({ unavailable: 'Gone' })]),
      ),
    ).toBe(true)
  })

  it('is false when at least one model can be used', () => {
    expect(needsModelSetup(view([option({ unavailable: 'Signed out' }), option({})]))).toBe(false)
  })
})
