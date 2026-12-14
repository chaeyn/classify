// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskModels, TaskPatch } from '@chaeyn/maru-protocol'
import { emptyTaskModels, type TaskModelsApi, type TaskModelsView } from '../../shared/task-models'
import { UiProvider } from './ui'
import { TaskModelsSettings } from './TaskModelsSettings'

afterEach(() => {
  cleanup()
})

function tier(model: string, extra: Partial<TaskModels['fast']> = {}): TaskModels['fast'] {
  return {
    model: { account: 'acct-claude', model },
    effort: 'medium',
    chain: [],
    source: 'auto',
    change: null,
    followChat: false,
    ...extra,
  }
}

function view(tasks: TaskModels): TaskModelsView {
  return {
    tasks,
    accounts: ['acct-claude'],
    accountChoices: [],
    choices: [
      {
        account: 'acct-claude',
        model: 'claude-sonnet-4-6',
        name: 'Sonnet',
        efforts: ['low', 'medium', 'high'],
        images: true,
        icon: 'providerClaude',
        accountLabel: 'Claude',
      },
      {
        account: 'acct-claude',
        model: 'claude-haiku-4-5',
        name: 'Haiku',
        efforts: ['low', 'medium', 'high'],
        images: true,
        icon: 'providerClaude',
        accountLabel: 'Claude',
      },
    ],
  }
}

function readyTasks(): TaskModels {
  return {
    ...emptyTaskModels(),
    default: tier('claude-sonnet-4-6', { followChat: true }),
    fast: tier('claude-haiku-4-5', {
      change:
        'Switched from claude-opus-4-6 to claude-haiku-4-5 because the previous model is unavailable.',
    }),
    standard: tier('claude-sonnet-4-6'),
    deep: tier('claude-opus-4-6', {
      model: { account: 'acct-gone', model: 'claude-opus-4-6' },
    }),
    visual: tier('claude-opus-4-6'),
  }
}

function apiFor(tasks: TaskModels) {
  const update = vi.fn(async (_patch: TaskPatch) => ({ ok: true as const }))
  const updateImage = vi.fn(async () => ({ ok: true as const }))
  const api: TaskModelsApi = {
    snapshot: async () => ({ state: 'ready', view: view(tasks) }),
    update,
    updateImage,
    onChange: () => () => undefined,
  }
  return { api, update, updateImage }
}

async function renderTasks(tasks = readyTasks()) {
  const built = apiFor(tasks)
  render(
    <UiProvider container={document.body}>
      <TaskModelsSettings api={built.api} />
    </UiProvider>,
  )
  expect(await screen.findByRole('heading', { name: 'Task models' })).toBeTruthy()
  return built
}

async function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' })
  await act(async () => undefined)
}

describe('Task models settings', () => {
  it('lists the five rows, shows a change, and hides image generation', async () => {
    await renderTasks()
    expect(screen.getByText('Default model')).toBeTruthy()
    expect(screen.getByText('Fast')).toBeTruthy()
    expect(screen.getByText('Standard')).toBeTruthy()
    expect(screen.getByText('Deep')).toBeTruthy()
    expect(screen.getByText('Visual')).toBeTruthy()
    expect(
      screen.getByText(
        'Switched from claude-opus-4-6 to claude-haiku-4-5 because the previous model is unavailable.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('This account is gone. Turns use the default model.')).toBeTruthy()
    expect(screen.queryByText('Image generation model')).toBeNull()
  })

  it('resets a tier to automatic', async () => {
    const { update } = await renderTasks()
    await openMenu('Fast options')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Reset to automatic' }))
    expect(update).toHaveBeenCalledWith({ tier: 'fast', reset: true })
  })

  it('sends the model chosen from the menu', async () => {
    const { update } = await renderTasks()
    await openMenu('Fast: Haiku')
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Sonnet, Claude' }))
    expect(update).toHaveBeenCalledWith({
      tier: 'fast',
      model: { account: 'acct-claude', model: 'claude-sonnet-4-6' },
    })
  })

  it('shows the image generation model only when a tool exists', async () => {
    const tasks = { ...readyTasks(), imageTool: true }
    const { updateImage } = await renderTasks(tasks)
    await openMenu('Image generation model: No model')
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Haiku, Claude' }))
    expect(updateImage).toHaveBeenCalledWith({ account: 'acct-claude', model: 'claude-haiku-4-5' })
  })

  it('renders nothing when the shell has no task models api', () => {
    render(
      <UiProvider container={document.body}>
        <TaskModelsSettings api={null} />
      </UiProvider>,
    )
    expect(screen.queryByRole('heading', { name: 'Task models' })).toBeNull()
  })
})
