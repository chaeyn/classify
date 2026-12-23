// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, SecretCard as SecretCardData } from '../../shared/assistant'
import type { SecretAnswer, SecretAnswerResult } from '../../shared/secrets'
import { SecretCard } from './SecretCard'
import { buildTimeline } from './timeline'
import { UiProvider } from './ui'

const LABEL = 'Anthropic API key'
const KEY = 'sk-test-0000-abcd'
const now = Date.now()

const message = (extra: Partial<Message> = {}): Message => ({
  id: 'secret-1',
  role: 'assistant',
  text: `${LABEL}\n\nTo answer with Claude\n\nSaves to account:anthropic/work`,
  timestamp: now - 60_000,
  attachments: [],
  error: false,
  tool: null,
  ...extra,
})

const card = (
  outcome: SecretCardData['outcome'],
  expiresAt = now + 10 * 60_000,
): SecretCardData => ({
  label: LABEL,
  reason: 'To answer with Claude',
  target: 'account:anthropic/work',
  expiresAt,
  outcome,
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'classify')
})

function install(answer: (request: SecretAnswer) => Promise<SecretAnswerResult>) {
  Object.defineProperty(window, 'classify', { configurable: true, value: { secrets: { answer } } })
}

function renderCard(data: SecretCardData) {
  render(
    <UiProvider container={null}>
      <SecretCard message={message({ secret: data })} card={data} />
    </UiProvider>,
  )
  return screen.getByRole('article', { name: LABEL })
}

const field = () => screen.getByLabelText(LABEL, { selector: 'input' }) as HTMLInputElement
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement

function paste(value: string) {
  fireEvent.input(field(), { target: { value } })
}

describe('secret card', () => {
  it('asks for the value in a masked field and says where it will be saved', () => {
    const article = renderCard(card(null))
    expect(article.getAttribute('data-state')).toBe('open')
    expect(field().type).toBe('password')
    expect(article.textContent).toContain('To answer with Claude')
    expect(article.querySelector('.secret-card-target')?.textContent).toBe(
      'Saves toaccount:anthropic/work',
    )
    expect(article.textContent).not.toContain('Stored in')
    expect(article.querySelector('code')?.textContent).toBe('account:anthropic/work')
    expect(save().disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('shows and hides the value', () => {
    renderCard(card(null))
    paste(KEY)
    const toggle = screen.getByRole('button', { name: 'Show value' })
    fireEvent.click(toggle)
    expect(field().type).toBe('text')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle)
    expect(field().type).toBe('password')
    expect(field().value).toBe(KEY)
  })

  it('saves the pasted value once, even from a double click, and clears the field', async () => {
    let finish: (result: SecretAnswerResult) => void = () => undefined
    const answer = vi.fn(
      () =>
        new Promise<SecretAnswerResult>((resolve) => {
          finish = resolve
        }),
    )
    install(answer)
    renderCard(card(null))
    paste(KEY)
    const input = field()
    await act(async () => {
      fireEvent.click(save())
      fireEvent.click(save())
    })
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith({ by: 'save', message: 'secret-1', value: KEY })
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    await act(async () => {
      finish({ ok: true, outcome: { by: 'saved', last4: 'abcd' } })
    })
    expect(input.value).toBe('')
    const article = screen.getByRole('article', { name: LABEL })
    expect(article.getAttribute('data-state')).toBe('saved')
    expect(article.querySelector('.secret-card-target')?.textContent).toBe(
      'Stored inaccount:anthropic/work',
    )
    expect(article.querySelector('input')).toBeNull()
  })

  it('cancels without sending a value', async () => {
    const answer = vi.fn(async (): Promise<SecretAnswerResult> => ({
      ok: true,
      outcome: { by: 'cancelled' },
    }))
    install(answer)
    const article = renderCard(card(null))
    paste(KEY)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    expect(answer).toHaveBeenCalledWith({ by: 'cancel', message: 'secret-1' })
    expect(article.getAttribute('data-state')).toBe('cancelled')
    expect(screen.getByText('Cancelled. Nothing was saved.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows a refusal and lets the person try again with the same value', async () => {
    const answer = vi
      .fn<(request: SecretAnswer) => Promise<SecretAnswerResult>>()
      .mockResolvedValueOnce({ ok: false, message: 'That is not an Anthropic key.' })
      .mockResolvedValueOnce({ ok: true, outcome: { by: 'saved', last4: 'abcd' } })
    install(answer)
    const article = renderCard(card(null))
    paste(KEY)
    await act(async () => {
      fireEvent.click(save())
    })
    expect(screen.getByRole('alert').textContent).toBe('That is not an Anthropic key.')
    expect(article.querySelector('.secret-card-target')?.textContent).toBe(
      'Saves toaccount:anthropic/work',
    )
    expect(article.textContent).not.toContain('Stored in')
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(field().value).toBe(KEY)
    expect(save().disabled).toBe(false)
    await act(async () => {
      fireEvent.click(save())
    })
    expect(answer).toHaveBeenCalledTimes(2)
    expect(answer).toHaveBeenLastCalledWith({ by: 'save', message: 'secret-1', value: KEY })
    expect(article.getAttribute('data-state')).toBe('saved')
  })

  it('shows only the last four characters once saved', () => {
    const article = renderCard(card({ by: 'saved', last4: 'abcd' }))
    expect(article.getAttribute('data-state')).toBe('saved')
    expect(article.querySelector('.secret-card-saved')?.textContent).toBe('••••abcd')
    expect(article.querySelector('.secret-card-target')?.textContent).toBe(
      'Stored inaccount:anthropic/work',
    )
    expect(article.textContent).not.toContain(KEY)
    expect(screen.getByText('Saved')).toBeTruthy()
    expect(article.querySelector('input')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('locks an open card whose deadline has passed as expired', () => {
    const article = renderCard(card(null, now - 1000))
    expect(article.getAttribute('data-state')).toBe('expired')
    expect(article.querySelector('.secret-card-target')?.textContent).toBe(
      'Targetaccount:anthropic/work',
    )
    expect(article.textContent).not.toContain('Stored in')
    expect(screen.getByText('Expired before an answer. Nothing was saved.')).toBeTruthy()
    expect(article.querySelector('input')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('expires while open and drops the typed value', () => {
    vi.useFakeTimers()
    try {
      const article = renderCard(card(null, Date.now() + 1500))
      paste(KEY)
      act(() => {
        vi.advanceTimersByTime(2000)
      })
      expect(article.getAttribute('data-state')).toBe('expired')
      expect(article.querySelector('input')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('is a timeline row in place of the bubble', () => {
    const row = message({ secret: card(null) })
    const items = buildTimeline({
      entries: [{ message: row, delivery: { state: 'delivered' } }],
      firstUnreadId: null,
      runs: [],
      draft: null,
      subagents: [],
      now,
    })
    expect(items.some((item) => item.kind === 'bubble')).toBe(false)
    const found = items.find((item) => item.kind === 'secret-card')
    expect(found?.kind === 'secret-card' ? found.card.target : null).toBe('account:anthropic/work')
  })
})
