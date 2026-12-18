// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { AssistantContext, type AssistantEnvironment } from './context'
import { Bubble } from './MessageBubble'
import type { AssistantStore } from './store'
import {
  EMPTY_ARTIFACT_VERSIONS,
  LoadedContext,
  ThreadContext,
  type MessageActions,
  type ThreadServices,
} from './thread-context'
import type { Delivery } from './timeline'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  vi.useRealTimers()
})

beforeEach(() => {
  setCurrentLanguage('en')
})

function failedMessage(text = 'Please check this.'): Message {
  return {
    id: 'local-1',
    role: 'user',
    text,
    timestamp: Date.parse('2026-12-14T02:00:00.000Z'),
    attachments: [],
    error: false,
    tool: null,
  }
}

type RenderOptions = {
  delivery: Extract<Delivery, { state: 'failed' | 'sending' }>
  resend?: boolean
  discard?: boolean
  text?: string
}

function renderFailed(options: RenderOptions) {
  const resend = vi.fn()
  const discardFailed = vi.fn()
  const message = failedMessage(options.text)
  const actions: MessageActions = {
    senderName: () => 'You',
    reply: vi.fn(),
    edit: vi.fn(),
    regenerate: vi.fn(),
    react: vi.fn(),
    targets: { editable: null, regenerable: null },
    reactions: {},
    ...(options.resend === false ? {} : { resend }),
    ...(options.discard === false ? {} : { discardFailed }),
  }
  const services: ThreadServices = {
    actions,
    compactDirectActions: false,
    mentionMembers: [],
    mentionTeams: [],
    artifactVersions: EMPTY_ARTIFACT_VERSIONS,
    jumpTo: () => undefined,
    announce: () => undefined,
  }
  const store = {
    getState: () => ({ index: { agents: [] } }),
    subscribe: () => () => undefined,
  } as unknown as AssistantStore
  const view = render(
    <AssistantContext.Provider value={{ store } as AssistantEnvironment}>
      <UiProvider container={document.body}>
        <ThreadContext.Provider value={services}>
          <LoadedContext.Provider value={() => true}>
            <Bubble
              message={message}
              delivery={options.delivery}
              active
              recent
              onActivate={() => undefined}
            />
          </LoadedContext.Provider>
        </ThreadContext.Provider>
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { ...view, message, resend, discardFailed }
}

describe('failed send actions', () => {
  it('puts Retry and Delete icon buttons left of the bubble and keeps the note below', () => {
    const { container } = renderFailed({
      delivery: { state: 'failed', error: 'Offline', retryable: true },
    })
    const article = container.querySelector('article')
    const row = article?.querySelector('.failed-send-row')
    const group = row?.querySelector('.failed-send-actions')
    const bubble = row?.querySelector('.bubble')
    expect(row && group && bubble).toBeTruthy()
    if (!row || !group || !bubble) return
    expect(group.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'Retry sending' })
    const remove = screen.getByRole('button', { name: 'Delete unsent message' })
    expect(group.contains(retry) && group.contains(remove)).toBe(true)
    expect(retry.querySelector('svg')).toBeTruthy()
    expect(remove.querySelector('svg')).toBeTruthy()
    expect(screen.getByText('Not sent: Offline').getAttribute('role')).toBe('status')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(container.querySelector('.text-button')).toBeNull()
    expect(article?.lastElementChild?.classList.contains('message-actions')).toBe(true)
  })

  it('resends the message when Retry is pressed', () => {
    const { resend, discardFailed, message } = renderFailed({
      delivery: { state: 'failed', error: 'Offline', retryable: true },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry sending' }))
    expect(resend).toHaveBeenCalledWith(message)
    expect(discardFailed).not.toHaveBeenCalled()
  })

  it('discards the message when Delete is pressed', () => {
    const { resend, discardFailed, message } = renderFailed({
      delivery: { state: 'failed', error: 'Offline', retryable: true },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete unsent message' }))
    expect(discardFailed).toHaveBeenCalledWith(message)
    expect(resend).not.toHaveBeenCalled()
  })

  it('shows only Delete when the failure cannot be retried', () => {
    renderFailed({ delivery: { state: 'failed', error: 'Offline' } })
    expect(screen.queryByRole('button', { name: 'Retry sending' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete unsent message' })).toBeTruthy()
    expect(screen.getByText('Not sent: Offline')).toBeTruthy()
  })

  it('labels the actions in Korean', () => {
    setCurrentLanguage('ko', ['ko-KR'])
    renderFailed({ delivery: { state: 'failed', error: 'Offline', retryable: true } })
    expect(screen.getByRole('button', { name: '다시 보내기' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '보내지 않은 메시지 삭제' })).toBeTruthy()
    expect(screen.getByText('보내지 못함: Offline')).toBeTruthy()
  })

  it('keeps both actions in the Tab order as native buttons with tooltips', async () => {
    vi.useFakeTimers()
    renderFailed({ delivery: { state: 'failed', error: 'Offline', retryable: true } })
    const retry = screen.getByRole('button', { name: 'Retry sending' })
    const remove = screen.getByRole('button', { name: 'Delete unsent message' })
    for (const button of [retry, remove]) {
      expect(button.tagName).toBe('BUTTON')
      expect(button.getAttribute('type')).toBe('button')
      expect(button.tabIndex).toBe(0)
      act(() => button.focus())
      expect(document.activeElement).toBe(button)
      for (const key of ['Enter', ' ']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        button.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
      }
      act(() => button.blur())
    }

    fireEvent.pointerMove(retry)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(screen.getByRole('tooltip', { name: 'Retry sending' })).toBeTruthy()
    fireEvent.pointerLeave(retry)
    fireEvent.pointerMove(document.body, { clientX: 400, clientY: 400 })
    act(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    fireEvent.pointerMove(remove)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(screen.getByRole('tooltip', { name: 'Delete unsent message' })).toBeTruthy()
  })

  it('shows a spinner and disables both actions while a retry runs', () => {
    const { resend, discardFailed } = renderFailed({
      delivery: { state: 'sending', retrying: { error: 'Offline' } },
    })
    const retry = screen.getByRole('button', {
      name: 'Retry sending',
    }) as HTMLButtonElement
    const remove = screen.getByRole('button', {
      name: 'Delete unsent message',
    }) as HTMLButtonElement
    expect(retry.disabled).toBe(true)
    expect(remove.disabled).toBe(true)
    expect(retry.getAttribute('aria-busy')).toBe('true')
    expect(retry.querySelector('.spinner')).toBeTruthy()
    expect(screen.getByText('Not sent: Offline').getAttribute('role')).toBe('status')
    fireEvent.click(retry)
    fireEvent.click(remove)
    expect(resend).not.toHaveBeenCalled()
    expect(discardFailed).not.toHaveBeenCalled()
  })
})
