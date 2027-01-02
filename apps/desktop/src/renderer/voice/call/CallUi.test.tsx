// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../../shared/i18n'
import { UiProvider } from '../../assistant/ui'
import type { SharedCall } from '../callClient'
import { CALL_IDLE, type CallFailure, type CallState } from '../callMachine'
import { CallBar, CallBarView, CallStart, CallStartButton } from './CallUi'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  delete (window as { classify?: unknown }).classify
  vi.restoreAllMocks()
})

function wrap(ui: ReactNode) {
  return render(<UiProvider container={null}>{ui}</UiProvider>)
}

function bar(
  state: CallState,
  handlers: Partial<{
    onMute(muted: boolean): void
    onEnd(): void
    onRetry(): void
  }> = {},
) {
  const onMute = vi.fn(handlers.onMute ?? (() => undefined))
  const onEnd = vi.fn(handlers.onEnd ?? (() => undefined))
  const onRetry = vi.fn(handlers.onRetry ?? (() => undefined))
  const view = wrap(<CallBarView state={state} onMute={onMute} onEnd={onEnd} onRetry={onRetry} />)
  return { view, onMute, onEnd, onRetry }
}

function active(overrides: Partial<CallState> = {}): CallState {
  return { ...CALL_IDLE, run: 1, phase: 'listening', ...overrides }
}

function fakeCall(initial: CallState) {
  let state = initial
  const listeners = new Set<() => void>()
  const set = (next: CallState) => {
    state = next
    for (const listener of listeners) listener()
  }
  const start = vi.fn((_sessionKey: string) => {
    set({ ...CALL_IDLE, run: state.run + 1, phase: 'listening' })
  })
  const end = vi.fn(async () => {
    set({ ...CALL_IDLE, run: state.run, turn: state.turn })
  })
  const mute = vi.fn((muted: boolean) => {
    if (state.phase === 'idle' || state.muted === muted) return
    set({ ...state, muted, partial: '' })
  })
  const toggleMute = vi.fn(() => mute(!state.muted))
  const call: SharedCall = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start,
    end,
    mute,
    toggleMute,
  }
  return { call, set, start, end, mute, toggleMute }
}

describe('call start control', () => {
  it('starts a call from an accessible labelled button and hides while active or failed', () => {
    const onStart = vi.fn()
    wrap(<CallStartButton onStart={onStart} />)
    const button = screen.getByRole('button', { name: 'Start call' })
    expect(button.getAttribute('type')).toBe('button')
    fireEvent.click(button)
    expect(onStart).toHaveBeenCalledOnce()
  })

  it('starts with the open conversation key, disables when unavailable, and hides while active', () => {
    const fake = fakeCall(CALL_IDLE)
    const view = wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:bot:main')
    expect(screen.queryByRole('button', { name: 'Start call' })).toBeNull()

    cleanup()
    const disabled = fakeCall(CALL_IDLE)
    const disabledView = wrap(
      <CallStart sessionKey="agent:bot:main" disabled call={disabled.call} />,
    )
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start call' }).disabled).toBe(
      true,
    )
    disabledView.unmount()

    const noKey = fakeCall(CALL_IDLE)
    wrap(<CallStart sessionKey={null} call={noKey.call} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start call' }).disabled).toBe(
      true,
    )
    noKey.set({ ...CALL_IDLE, failure: { kind: 'outdated' } })
    view.unmount()
  })

  it('labels the start control in Korean', () => {
    setCurrentLanguage('ko')
    wrap(<CallStartButton onStart={() => undefined} />)
    expect(screen.getByRole('button', { name: '통화 시작' })).toBeTruthy()
  })
})

describe('call bar', () => {
  it('shows the state, live partial transcript, Mute, and End with polite status', () => {
    const { onMute, onEnd } = bar(active({ turn: 1, partial: 'What is on my calendar?' }))
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Listening…')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(screen.getByText('What is on my calendar?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(onMute).toHaveBeenCalledExactlyOnceWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'End call' }))
    expect(onEnd).toHaveBeenCalledOnce()
  })

  it('renders starting, thinking, speaking, muted, and waiting states', () => {
    bar(active({ phase: 'starting' }))
    expect(screen.getByRole('status').textContent).toBe('Starting call…')
    cleanup()

    bar(active({ phase: 'thinking', turn: 1, partial: 'Summarize the notes' }))
    expect(screen.getByRole('status').textContent).toBe('Thinking…')
    expect(screen.getByText('Summarize the notes')).toBeTruthy()
    cleanup()

    bar(active({ phase: 'speaking', turn: 1 }))
    expect(screen.getByRole('status').textContent).toBe('Speaking…')
    cleanup()

    bar(active({ phase: 'working', turn: 1 }))
    expect(screen.getByRole('status').textContent).toBe('Working… you can keep talking')
    cleanup()

    bar(
      active({
        phase: 'thinking',
        turn: 1,
        turnError: { kind: 'stt-failed', error: 'engine stalled' },
      }),
    )
    expect(screen.getByRole('alert').textContent).toBe('Speech recognition failed. engine stalled')
    expect(screen.getByRole('button', { name: 'Mute' })).toBeTruthy()
    cleanup()

    const muted = bar(active({ muted: true }))
    expect(screen.getByRole('status').textContent).toBe('Muted')
    const unmute = screen.getByRole('button', { name: 'Unmute' })
    expect(unmute.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(unmute)
    expect(muted.onMute).toHaveBeenCalledExactlyOnceWith(false)
    cleanup()

    for (const [waitingFor, copy] of [
      ['approval', 'Waiting for your approval on screen'],
      ['choice', 'Waiting for your choice on screen'],
      ['draft', 'Waiting for your draft on screen'],
    ] as const) {
      bar(active({ waitingFor }))
      expect(screen.getByText(copy)).toBeTruthy()
      cleanup()
    }
  })

  it('shows each failure with a reason and Retry and End actions', () => {
    const failures: { failure: CallFailure; text: string }[] = [
      {
        failure: { kind: 'outdated' },
        text: 'This needs a newer Classify Server. Update Classify Server.',
      },
      {
        failure: { kind: 'microphone' },
        text: 'Classify cannot use the microphone. Check that one is connected and allowed in your system settings.',
      },
      {
        failure: { kind: 'stt-unready', notice: { kind: 'not-installed', engine: 'cohere-nano' } },
        text: 'Voice input needs the built-in voice engine. Install it with `classify settings set --voice-install`, or use the setup guide.',
      },
      {
        failure: { kind: 'tts-unready', notice: { kind: 'no-engine' } },
        text: 'No text-to-speech engine is ready on Classify Server. The setup guide has the steps.',
      },
      {
        failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
        text: 'The call disconnected. Classify Server is not connected.',
      },
      {
        failure: { kind: 'stt-failed', error: 'engine stalled' },
        text: 'Speech recognition failed. engine stalled',
      },
      {
        failure: { kind: 'tts-failed', error: 'engine crashed' },
        text: 'Speech playback failed. engine crashed',
      },
      {
        failure: { kind: 'send-failed', error: 'The bot is busy.' },
        text: 'Couldn’t send the message. The bot is busy.',
      },
      { failure: { kind: 'failed', error: 'boom' }, text: 'The call failed. boom' },
    ]
    for (const entry of failures) {
      const { onRetry, onEnd } = bar({ ...CALL_IDLE, failure: entry.failure })
      const alert = screen.getByRole('alert')
      expect(alert.textContent).toBe(entry.text)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(onRetry).toHaveBeenCalledOnce()
      fireEvent.click(screen.getByRole('button', { name: 'End call' }))
      expect(onEnd).toHaveBeenCalledOnce()
      cleanup()
    }
  })

  it('uses the macOS microphone guidance on a Mac', () => {
    ;(window as { classify?: unknown }).classify = { platform: 'darwin' }
    bar({ ...CALL_IDLE, failure: { kind: 'microphone' } })
    expect(screen.getByRole('alert').textContent).toBe(
      'Classify cannot use the microphone. Allow it in System Settings > Privacy & Security > Microphone.',
    )
  })

  it('labels phases, actions, waiting, and errors in Korean', () => {
    setCurrentLanguage('ko')
    bar(active({ phase: 'listening', partial: '오늘 일정 알려줘' }))
    expect(screen.getByRole('status').textContent).toBe('듣는 중…')
    expect(screen.getByText('오늘 일정 알려줘')).toBeTruthy()
    expect(screen.getByRole('button', { name: '음소거' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '통화 종료' })).toBeTruthy()
    cleanup()

    bar(active({ phase: 'working', turn: 1 }))
    expect(screen.getByRole('status').textContent).toBe('작업 중… 계속 말해도 돼요')
    cleanup()

    bar(active({ muted: true }))
    expect(screen.getByRole('status').textContent).toBe('음소거됨')
    expect(screen.getByRole('button', { name: '음소거 해제' })).toBeTruthy()
    cleanup()

    bar(active({ waitingFor: 'choice' }))
    expect(screen.getByText('화면에서 선택을 기다리는 중이에요')).toBeTruthy()
    cleanup()

    bar({
      ...CALL_IDLE,
      failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })
    expect(screen.getByRole('alert').textContent).toBe(
      '통화 연결이 끊어졌어요. Classify Server is not connected.',
    )
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '통화 종료' })).toBeTruthy()
  })
})

describe('connected call bar lifecycle', () => {
  it('toggles mute, ends the call, and retries from a failure through the shared call', async () => {
    const fake = fakeCall(active({ turn: 1, partial: 'Hi' }))
    wrap(<CallBar sessionKey="agent:bot:main" call={fake.call} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(fake.mute).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'End call' }))
    expect(fake.end).toHaveBeenCalledOnce()
    expect(screen.queryByRole('region', { name: 'Voice call' })).toBeNull()

    act(() => {
      fake.set({ ...CALL_IDLE, failure: { kind: 'disconnected', error: 'offline' } })
    })
    expect(screen.getByRole('alert').textContent).toBe('The call disconnected. offline')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:bot:main')
  })

  it('ends the call on unmount, page hide, and before unload', () => {
    const first = fakeCall(active({ turn: 1 }))
    const view = wrap(<CallBar sessionKey="agent:bot:main" call={first.call} />)
    view.unmount()
    expect(first.end).toHaveBeenCalledOnce()

    const second = fakeCall(active({ turn: 1 }))
    wrap(<CallBar sessionKey="agent:bot:main" call={second.call} />)
    window.dispatchEvent(new Event('pagehide'))
    expect(second.end).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('beforeunload'))
    expect(second.end).toHaveBeenCalledTimes(2)
  })
})
