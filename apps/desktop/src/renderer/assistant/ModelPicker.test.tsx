// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../shared/i18n'
import { t } from '../i18n'
import type { Choice, ModelOption } from '../../shared/session-settings'
import { ModelPicker } from './ModelPicker'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  Reflect.deleteProperty(window, 'classify')
})

const pickerCss = readFileSync(join(__dirname, 'model-picker.css'), 'utf8')

const LEVELS: Choice[] = ['low', 'medium', 'high', 'max'].map((id) => ({ id, label: id }))

const MODELS: ModelOption[] = [
  {
    ref: '@auto/claude-opus-5-5',
    name: 'Claude Opus 5.5',
    short: 'Claude Opus 5.5',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: null,
    status: 'current',
  },
  {
    ref: '@auto/claude-opus-4-6',
    name: 'Claude Opus 4.6',
    short: 'Claude Opus 4.6',
    group: 'Claude',
    provider: 'claude',
    account: 'Claude Pro',
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: null,
    status: 'legacy',
  },
  {
    ref: '@auto/gpt-5-2',
    name: 'GPT-5.2',
    short: 'GPT-5.2',
    group: 'ChatGPT',
    provider: 'chatgpt',
    account: 'Work key',
    unavailable: null,
    thinkingLevels: LEVELS,
    thinkingDefault: null,
    status: 'current',
    isNew: true,
  },
  {
    ref: 'acme/offline',
    name: 'Offline Model',
    group: 'Offline',
    provider: 'openai-compatible',
    unavailable: 'Signed out',
    thinkingLevels: [],
    thinkingDefault: null,
  },
]

function modelAt(index: number): ModelOption {
  const model = MODELS[index]
  if (!model) throw new Error('missing model fixture')
  return model
}

const CURRENT = {
  name: 'Claude Opus 5.5',
  effort: 'High',
  effortId: 'high',
  provider: 'claude',
}

type SetupOptions = {
  models?: readonly ModelOption[]
  current?: typeof CURRENT
  showCurrent?: boolean
  selectedRef?: string | null
  follow?: { label: string; detail?: string }
  effortValue?: string | null
  effortLevels?: readonly Choice[]
  keepOpen?: boolean
  scope?: 'chat' | 'bot'
  status?: { tone: 'error' | 'notice'; text: string; withRetry?: boolean }
  checkingAgain?: boolean
  saving?: boolean
  withCheckAgain?: boolean
  withSettings?: boolean
}

function setup(options: SetupOptions = {}) {
  const onPickModel = vi.fn()
  const onPickEffort = vi.fn()
  const onFollow = vi.fn()
  const onCheckAgain = vi.fn()
  const onOpenSettings = vi.fn()
  const onScopePick = vi.fn()
  const onRetry = vi.fn()
  const status = options.status
    ? {
        tone: options.status.tone,
        text: options.status.text,
        ...(options.status.withRetry ? { onRetry } : {}),
      }
    : null
  const scope = options.scope
    ? {
        value: options.scope,
        options: [
          {
            value: 'chat' as const,
            label: t('composer.scopeChat'),
            title: t('composer.scopeChatHint'),
          },
          {
            value: 'bot' as const,
            label: t('composer.scopeBot'),
            title: t('composer.scopeBotHint'),
          },
        ],
        onPick: onScopePick,
      }
    : undefined
  render(
    <UiProvider container={null}>
      <ModelPicker
        models={options.models ?? MODELS}
        current={options.current ?? CURRENT}
        showCurrent={options.showCurrent}
        selectedRef={options.selectedRef ?? null}
        follow={options.follow ? { ...options.follow, onPick: onFollow } : undefined}
        effort={{
          levels: options.effortLevels ?? LEVELS,
          value: options.effortValue === undefined ? 'high' : options.effortValue,
          onPick: onPickEffort,
          keepOpen: options.keepOpen,
        }}
        scope={scope}
        status={status}
        checkingAgain={options.checkingAgain}
        saving={options.saving}
        onPickModel={onPickModel}
        onCheckAgain={options.withCheckAgain ? onCheckAgain : undefined}
        onOpenSettings={options.withSettings ? onOpenSettings : undefined}
        trigger={
          <button type="button" aria-label="Open models">
            Open models
          </button>
        }
      />
    </UiProvider>,
  )
  return {
    onPickModel,
    onPickEffort,
    onFollow,
    onCheckAgain,
    onOpenSettings,
    onScopePick,
    onRetry,
  }
}

async function openPicker() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Open models' }), { key: 'Enter' })
  await act(async () => undefined)
  return screen.getByRole('menu')
}

async function closePicker() {
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  await act(async () => undefined)
}

describe('ModelPicker', () => {
  it('filters models by search, reports the count, clears, and resets on reopen', async () => {
    const calls = setup()
    const menu = await openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)
    expect(search.getAttribute('placeholder')).toBe('Search models')

    fireEvent.change(search, { target: { value: 'gpt' } })
    expect(screen.getByRole('status').textContent).toBe('1 model found')
    expect(within(menu).getByRole('menuitemradio', { name: /^GPT-5\.2/ })).toBeTruthy()
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Opus/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'claude-opus-5' } })
    expect(screen.getByRole('status').textContent).toBe('1 model found')
    fireEvent.change(search, { target: { value: 'claude' } })
    expect(screen.getByRole('status').textContent).toBe('2 models found')
    expect(within(menu).getByRole('menuitemradio', { name: /^Claude Opus 4\.6/ })).toBeTruthy()

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByRole('status').textContent).toBe('No models match "zzz".')
    expect(menu.querySelector('.model-picker-empty')?.textContent).toBe('No models match "zzz".')
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Opus/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect((search as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('status')).toBeNull()
    expect(within(menu).getByRole('menuitemradio', { name: /^Claude Opus 5\.5/ })).toBeTruthy()
    expect(calls.onPickModel).not.toHaveBeenCalled()
    expect(calls.onPickEffort).not.toHaveBeenCalled()

    fireEvent.change(search, { target: { value: 'gpt' } })
    await closePicker()
    await openPicker()
    expect(
      (screen.getByRole('searchbox', { name: 'Search models' }) as HTMLInputElement).value,
    ).toBe('')
    expect(screen.getByRole('menuitemradio', { name: /^Claude Opus 5\.5/ })).toBeTruthy()
  })

  it('keeps follow available but never targets the current row during search', async () => {
    setup({ follow: { label: 'Follow bot model', detail: 'Claude Opus 5.5 High' } })
    const menu = await openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'gpt' } })
    expect(menu.querySelector('.model-picker-current')?.textContent).toContain('Claude Opus 5.5')
    expect(within(menu).getByRole('menuitem', { name: /^Follow bot model/ })).toBeTruthy()
    expect(menu.querySelector('.model-picker-list .menu-separator')).toBeTruthy()
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Opus/ })).toBeNull()
    expect(menu.querySelector('.model-picker-current')?.getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(menu.querySelector('.model-picker-current')).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: /^Follow bot model/ })).toBeTruthy()
    expect(menu.querySelector('.model-picker-list .menu-separator')).toBeNull()
    expect(menu.querySelector('.model-picker-empty')?.textContent).toBe('No models match "zzz".')
  })

  it('groups models in server order with provider marks, badges, and one unavailable reason per group', async () => {
    setup({ selectedRef: '@auto/claude-opus-4-6', follow: { label: 'Follow bot model' } })
    const menu = await openPicker()
    const headings = [...menu.querySelectorAll('.model-group-heading')]
    expect(headings.map((node) => node.textContent)).toEqual(['Claude', 'ChatGPT', 'Offline'])
    for (const heading of headings) {
      expect(heading.querySelector('.provider-mark')).toBeTruthy()
    }
    const order = [...menu.querySelectorAll('.model-picker-choices .menu-item-title')].map(
      (node) => node.textContent,
    )
    expect(order).toEqual([
      'Claude Opus 5.5',
      'Claude Opus 4.6',
      'More models',
      'GPT-5.2',
      'Offline Model',
    ])
    expect(within(menu).queryByText('New')).toBeNull()
    expect(within(menu).getByText('Legacy').className).toBe('model-legacy-badge')
    const gpt = within(menu).getByRole('menuitemradio', { name: 'GPT-5.2, ChatGPT' })
    expect(gpt.querySelector('.provider-mark')).toBeTruthy()
    expect(gpt.querySelector('.menu-item-title')?.getAttribute('title')).toBe('gpt-5-2')
    const offline = within(menu).getByRole('menuitemradio', { name: 'Offline Model, Offline' })
    expect(offline.getAttribute('aria-disabled')).toBe('true')
    expect(offline.textContent).not.toContain('Signed out')
    expect(within(menu).getAllByText('Signed out')).toHaveLength(1)
    expect(menu.querySelector('.model-group-reason')?.textContent).toBe('Signed out')
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Claude Opus 4.6, Legacy, Claude' }),
    ).toBeTruthy()
  })

  it('shows each signed-out account reason once for a provider group', async () => {
    const signedOut: ModelOption[] = [
      {
        ...modelAt(0),
        ref: '@auto/claude-opus',
        name: 'Claude Opus',
        short: 'Claude Opus',
        unavailable: 'Claude Pro: needs sign-in',
      },
      {
        ...modelAt(0),
        ref: '@auto/claude-sonnet',
        name: 'Claude Sonnet',
        short: 'Claude Sonnet',
        unavailable: 'Claude Pro: needs sign-in',
      },
      {
        ...modelAt(0),
        ref: '@auto/claude-haiku',
        name: 'Claude Haiku',
        short: 'Claude Haiku',
        unavailable: 'Claude Max: signed out',
      },
    ]
    setup({ models: signedOut })
    const menu = await openPicker()
    const reasons = menu.querySelector('.model-group-reason') as HTMLElement
    expect(reasons.textContent).toBe('Claude Pro: needs sign-in · Claude Max: signed out')
    expect(within(menu).getAllByText(/Claude Pro: needs sign-in/)).toHaveLength(1)
    for (const name of ['Claude Opus', 'Claude Sonnet', 'Claude Haiku']) {
      const row = within(menu).getByRole('menuitemradio', { name: `${name}, Claude` })
      expect(row.getAttribute('aria-disabled')).toBe('true')
      expect(row.textContent).toBe(name)
    }
  })

  it('allots the tall menu height when six or more rows are present', async () => {
    const six: ModelOption[] = Array.from({ length: 6 }, (_, index) => ({
      ...modelAt(0),
      ref: `@auto/model-${String(index)}`,
      name: `Model ${String(index)}`,
      short: `Model ${String(index)}`,
    }))
    setup({ models: six })
    const tall = await openPicker()
    expect(tall.hasAttribute('data-tall')).toBe(true)
    cleanup()
    setup()
    const short = await openPicker()
    expect(short.hasAttribute('data-tall')).toBe(false)
  })

  it('folds legacy models under More models and keeps a selected legacy model visible', async () => {
    setup()
    const menu = await openPicker()
    expect(within(menu).queryByRole('menuitemradio', { name: /Claude Opus 4\.6/ })).toBeNull()
    const older = within(menu).getByRole('menuitem', { name: 'More models' })
    expect(older.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(older)
    await act(async () => undefined)
    expect(
      within(screen.getByRole('menu')).getByRole('menuitemradio', { name: /^Claude Opus 4\.6/ }),
    ).toBeTruthy()
    expect(
      within(screen.getByRole('menu'))
        .getByRole('menuitem', { name: 'More models' })
        .getAttribute('aria-expanded'),
    ).toBe('true')
    cleanup()

    setup({ selectedRef: '@auto/claude-opus-4-6' })
    await openPicker()
    const selected = screen.getByRole('menuitemradio', { name: 'Claude Opus 4.6, Legacy, Claude' })
    expect(selected.getAttribute('aria-checked')).toBe('true')
    expect(
      screen.getByRole('menuitem', { name: 'More models' }).getAttribute('aria-expanded'),
    ).toBe('false')
  })

  it('shows the current row and follow row, closing on current and calling follow', async () => {
    const calls = setup({
      follow: { label: 'Follow bot model', detail: 'Claude Opus 5.5 High' },
    })
    const menu = await openPicker()
    const current = menu.querySelector('.model-picker-current') as HTMLElement
    expect(current.getAttribute('role')).toBe('menuitem')
    expect(current.textContent).toContain('Claude Opus 5.5')
    const effort = current.querySelector('.composer-model-effort')
    expect(effort?.textContent).toBe('High')
    expect(effort?.getAttribute('data-effort')).toBe('high')
    expect(current.querySelector('.icon')).toBeTruthy()

    const follow = within(menu).getByRole('menuitem', { name: /^Follow bot model/ })
    expect(follow.textContent).toContain('Claude Opus 5.5 High')
    fireEvent.click(follow)
    await act(async () => undefined)
    expect(calls.onFollow).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()

    const reopened = await openPicker()
    fireEvent.click(reopened.querySelector('.model-picker-current') as HTMLElement)
    await act(async () => undefined)
    expect(calls.onPickModel).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('picks an effort level or Default and labels Ultra', async () => {
    const calls = setup()
    let menu = await openPicker()
    expect(within(menu).getByText('Effort')).toBeTruthy()
    expect(
      within(menu).getByRole('menuitemradio', { name: 'High' }).getAttribute('aria-checked'),
    ).toBe('true')
    const ultra = within(menu).getByRole('menuitemradio', { name: 'Ultra' })
    expect(ultra.getAttribute('data-effort')).toBe('max')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Low' }))
    await act(async () => undefined)
    expect(calls.onPickEffort).toHaveBeenCalledWith('low')
    expect(screen.queryByRole('menu')).toBeNull()

    menu = await openPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Default' }))
    await act(async () => undefined)
    expect(calls.onPickEffort).toHaveBeenCalledWith(null)
  })

  it('renders scope pills that call onPick and keep the menu open', async () => {
    const calls = setup({ scope: 'chat' })
    const menu = await openPicker()
    expect(within(menu).getByText('Scope')).toBeTruthy()
    const pills = menu.querySelector('.model-picker-scope-pills') as HTMLElement
    expect(pills.style.getPropertyValue('--pill-index')).toBe('0')
    expect(pills.style.getPropertyValue('--pill-count')).toBe('2')
    expect(menu.querySelector('.model-picker-scope-thumb')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    const chat = within(menu).getByRole('menuitemradio', { name: 'This chat' })
    const bot = within(menu).getByRole('menuitemradio', { name: 'This bot' })
    expect(chat.getAttribute('aria-checked')).toBe('true')
    expect(bot.getAttribute('aria-checked')).toBe('false')
    expect(chat.getAttribute('data-scope-pill')).toBe('chat')
    fireEvent.click(bot)
    await act(async () => undefined)
    expect(calls.onScopePick).toHaveBeenCalledWith('bot')
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('shows Check again and Settings, disables while checking, and keeps the menu open on check', async () => {
    const calls = setup({ withCheckAgain: true, withSettings: true })
    let menu = await openPicker()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(calls.onCheckAgain).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Settings > Models' }),
    )
    await act(async () => undefined)
    expect(calls.onOpenSettings).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    cleanup()

    const busy = setup({ checkingAgain: true, withCheckAgain: true })
    menu = await openPicker()
    expect(within(menu).getByRole('status').textContent).toBe('Checking models…')
    expect(
      within(menu).getByRole('menuitem', { name: 'Check again' }).getAttribute('aria-disabled'),
    ).toBe('true')
    expect(busy.onCheckAgain).not.toHaveBeenCalled()
  })

  it('shows the error status with one reload action and only shows Settings when provided', async () => {
    const calls = setup({
      status: {
        tone: 'error',
        text: 'Couldn’t load models. HTTP 401',
        withRetry: true,
      },
    })
    let menu = await openPicker()
    const status = within(menu).getByRole('status')
    expect(status.textContent).toBe('Couldn’t load models. HTTP 401')
    expect(status.getAttribute('data-tone')).toBe('error')
    expect(within(menu).queryByRole('menuitem', { name: 'Settings > Models' })).toBeNull()
    expect(menu.querySelectorAll('.model-picker-reload')).toHaveLength(1)
    expect(within(menu).queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(calls.onRetry).toHaveBeenCalledTimes(1)
    expect(calls.onCheckAgain).not.toHaveBeenCalled()
    cleanup()

    setup({ withSettings: true })
    menu = await openPicker()
    expect(within(menu).getByRole('menuitem', { name: 'Settings > Models' })).toBeTruthy()
  })

  it('uses onCheckAgain instead of the status onRetry when both exist', async () => {
    const calls = setup({
      status: {
        tone: 'notice',
        text: 'Work key may be out of date.',
        withRetry: true,
      },
      withCheckAgain: true,
    })
    const menu = await openPicker()
    expect(menu.querySelectorAll('.model-picker-reload')).toHaveLength(1)
    expect(within(menu).queryByRole('menuitem', { name: 'Retry' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Check again' }))
    await act(async () => undefined)
    expect(calls.onCheckAgain).toHaveBeenCalledTimes(1)
    expect(calls.onRetry).not.toHaveBeenCalled()
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('disables models, effort levels, and Check again while saving', async () => {
    setup({ saving: true, withCheckAgain: true })
    const menu = await openPicker()
    expect(
      within(menu)
        .getByRole('menuitemradio', { name: /^GPT-5\.2/ })
        .getAttribute('aria-disabled'),
    ).toBe('true')
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Low' }).getAttribute('aria-disabled'),
    ).toBe('true')
    expect(
      within(menu).getByRole('menuitem', { name: 'Check again' }).getAttribute('aria-disabled'),
    ).toBe('true')
  })

  it('shows model names without metadata chips, descriptions, or New badges', async () => {
    const rich: ModelOption = {
      ...modelAt(0),
      isNew: true,
      contextWindow: 200000,
      images: true,
      tools: true,
      pricing: { input: 3, output: 15 },
      family: 'fable',
      releasedAt: '2026-12-15T12:00:00.000Z',
      description: 'Deep reasoning model.',
    }
    const free: ModelOption = {
      ...modelAt(0),
      ref: '@auto/free-model',
      name: 'Free Model',
      short: 'Free Model',
      group: 'Free',
      provider: 'openai-compatible',
      contextWindow: 128000,
      images: false,
      tools: false,
      pricing: { input: 0, output: 0 },
      family: '',
      releasedAt: 'not-a-date',
      description: '',
    }
    const offline: ModelOption = {
      ...modelAt(3),
      contextWindow: 200000,
      description: 'Offline description.',
    }
    setup({ models: [rich, free, offline] })
    const menu = await openPicker()

    const richRow = within(menu).getByRole('menuitemradio', { name: 'Claude Opus 5.5, Claude' })
    expect(richRow.querySelector('.model-meta-chip')).toBeNull()
    expect(richRow.querySelector('.model-meta')).toBeNull()
    expect(richRow.querySelector('.choice-detail')).toBeNull()
    expect(richRow.querySelector('.model-new-badge')).toBeNull()
    expect(richRow.textContent).toContain('Claude Opus 5.5')
    expect(within(menu).queryByText('Deep reasoning model.')).toBeNull()
    expect(within(menu).queryByText('Released Dec 2026')).toBeNull()
    expect(within(menu).queryByText('New')).toBeNull()

    const freeRow = within(menu).getByRole('menuitemradio', { name: 'Free Model, Free' })
    expect(freeRow.querySelector('.model-meta')).toBeNull()
    expect(freeRow.querySelector('.choice-detail')).toBeNull()
    expect(freeRow.querySelector('.model-new-badge')).toBeNull()

    const offlineRow = within(menu).getByRole('menuitemradio', {
      name: 'Offline Model, Offline',
    })
    expect(offlineRow.querySelector('.choice-detail')).toBeNull()
    expect(within(menu).queryByText('Offline description.')).toBeNull()
    expect(within(menu).getAllByText('Signed out')).toHaveLength(1)
  })

  it('keeps legacy badges and folds models without metadata on the row', async () => {
    setup({
      selectedRef: '@auto/claude-opus-4-6',
      models: [
        {
          ...modelAt(0),
          isNew: true,
          contextWindow: 200000,
          images: true,
          tools: true,
          pricing: { input: 3, output: 15 },
          family: 'fable',
          releasedAt: '2026-12-15T12:00:00.000Z',
          description: 'Deep reasoning model.',
        },
        modelAt(1),
        modelAt(3),
      ],
    })
    const menu = await openPicker()

    const currentRow = within(menu).getByRole('menuitemradio', {
      name: 'Claude Opus 5.5, Claude',
    })
    expect(currentRow.querySelector('.model-meta')).toBeNull()
    expect(currentRow.querySelector('.choice-detail')).toBeNull()
    expect(currentRow.querySelector('.model-new-badge')).toBeNull()
    expect(within(menu).queryByText('Deep reasoning model.')).toBeNull()
    expect(within(menu).queryByText('Released Dec 2026')).toBeNull()

    const legacy = within(menu).getByRole('menuitemradio', {
      name: 'Claude Opus 4.6, Legacy, Claude',
    })
    expect(legacy.querySelector('.model-legacy-badge')?.textContent).toBe('Legacy')
    expect(legacy.querySelector('.model-meta')).toBeNull()
  })

  it('hides the current row when showCurrent is false, and renders without a current row', async () => {
    setup({ showCurrent: false })
    const menu = await openPicker()
    expect(menu.querySelector('.model-picker-current')).toBeNull()
    expect(within(menu).getByRole('menuitemradio', { name: /^Claude Opus 5\.5/ })).toBeTruthy()
    expect(within(menu).queryByText('Claude Opus 5.5 High')).toBeNull()
  })

  it('keeps the menu open while picking an effort when keepOpen is set', async () => {
    const calls = setup({ keepOpen: true })
    const menu = await openPicker()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Low' }))
    await act(async () => undefined)
    expect(calls.onPickEffort).toHaveBeenCalledWith('low')
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Default' }),
    )
    await act(async () => undefined)
    expect(calls.onPickEffort).toHaveBeenCalledWith(null)
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('renders Korean labels', async () => {
    setCurrentLanguage('ko')
    setup({ scope: 'chat', withCheckAgain: true, withSettings: true })
    const menu = await openPicker()
    expect(screen.getByRole('searchbox', { name: '모델 검색' })).toBeTruthy()
    expect(within(menu).getByText('추론 수준')).toBeTruthy()
    expect(within(menu).getByText('범위')).toBeTruthy()
    expect(within(menu).getByRole('menuitemradio', { name: '이 채팅' })).toBeTruthy()
    expect(within(menu).getByRole('menuitemradio', { name: '이 봇' })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: '다시 확인' })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: '설정 > Models' })).toBeTruthy()
    expect(within(menu).queryByText('신규')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: '모델 검색' }), {
      target: { value: 'gpt' },
    })
    expect(within(menu).getByRole('status').textContent).toBe('모델 1개를 찾았어요')
  })

  it('gives the list a tall scroll area inside the available menu height', () => {
    const menu = /\.model-picker-menu\s*\{[^}]*\}/.exec(pickerCss)?.[0] ?? ''
    expect(menu).toContain(
      'max-height: min(640px, var(--radix-dropdown-menu-content-available-height, 100vh))',
    )
    const list = /\.model-picker-list\s*\{[^}]*\}/.exec(pickerCss)?.[0] ?? ''
    expect(list).toContain('overflow-y: auto')
    expect(list).toContain('flex: 1 1 auto')
    const tall = /\.model-picker-menu\[data-tall\]\s*\{[^}]*\}/.exec(pickerCss)?.[0] ?? ''
    expect(tall).toContain(
      'height: min(600px, var(--radix-dropdown-menu-content-available-height, 100vh))',
    )
    const reason = /\.model-group-reason\s*\{[^}]*\}/.exec(pickerCss)?.[0] ?? ''
    expect(reason).toContain('color: var(--text-secondary)')
  })

  it('opens with the search input focused, picks by arrow and Enter, and closes on Escape', async () => {
    const calls = setup()
    await openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'gpt' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const focused = document.activeElement as HTMLElement
    expect(focused.getAttribute('role')).toBe('menuitemradio')
    expect(focused.textContent).toContain('GPT-5.2')
    fireEvent.keyDown(focused, { key: 'Enter' })
    await act(async () => undefined)
    expect(calls.onPickModel).toHaveBeenCalledWith('@auto/gpt-5-2')
    expect(screen.queryByRole('menu')).toBeNull()

    await openPicker()
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search models' }), {
      key: 'Escape',
    })
    await act(async () => undefined)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
