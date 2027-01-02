// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLanguage } from '../../../shared/i18n'
import { UiProvider } from '../../assistant/ui'
import type { SharedCall } from '../callClient'
import { CALL_IDLE, type CallFailure, type CallState } from '../callMachine'
import type { VoiceCallDuplexStatus } from '../../../shared/voice'
import { CallBar, CallBarView, CallCard, CallCardView, CallStart, CallStartButton } from './CallUi'
import { setCallTranscriptOpen } from './callTranscript'
import { CallIndicator } from './CallIndicator'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
  setCallTranscriptOpen(true)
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

function fakeCall(initial: CallState, initialSessionKey: string | null = null) {
  let state = initial
  let sessionKey = initialSessionKey
  const listeners = new Set<() => void>()
  const set = (next: CallState) => {
    state = next
    for (const listener of listeners) listener()
  }
  const start = vi.fn((key: string, mode?: 'default' | 'duplex') => {
    sessionKey = key
    set({
      ...CALL_IDLE,
      run: state.run + 1,
      phase: 'listening',
      startedAt: Date.now(),
      ...(mode === 'duplex' ? { mode: 'duplex' } : {}),
    })
  })
  const end = vi.fn(async () => {
    sessionKey = null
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
    sessionKey: () => sessionKey,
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

  it('keeps the call when the bar unmounts and ends on page hide and before unload', () => {
    const first = fakeCall(active({ turn: 1 }))
    const view = wrap(<CallBar sessionKey="agent:bot:main" call={first.call} />)
    view.unmount()
    expect(first.end).not.toHaveBeenCalled()

    const second = fakeCall(active({ turn: 1 }))
    wrap(<CallBar sessionKey="agent:bot:main" call={second.call} />)
    window.dispatchEvent(new Event('pagehide'))
    expect(second.end).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('beforeunload'))
    expect(second.end).toHaveBeenCalledTimes(2)
  })
})

function setServerFeatures(features?: readonly string[]) {
  const view = {
    reach: null,
    status: {
      kind: 'connected' as const,
      ...(features === undefined ? {} : { features }),
    },
  }
  ;(window as { classify?: unknown }).classify = {
    connection: {
      classifyServer: {
        get: async () => view,
        onChange: () => () => undefined,
      },
    },
  }
}

function withDuplexStatus(
  fake: ReturnType<typeof fakeCall>,
  status: VoiceCallDuplexStatus | (() => Promise<VoiceCallDuplexStatus>),
) {
  const duplexStatus = vi.fn(async () =>
    typeof status === 'function'
      ? { ok: true as const, value: await status() }
      : { ok: true as const, value: status },
  )
  return {
    ...fake,
    call: { ...fake.call, duplexStatus } as SharedCall,
    duplexStatus,
  }
}

async function openModeMenu(name = 'Call options') {
  const trigger = screen.getByRole('button', { name })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  await act(async () => undefined)
  return screen.getByRole('menu')
}

describe('call mode menu', () => {
  it('stays hidden without the server feature, an old feature list, or a status provider', async () => {
    setServerFeatures([])
    const withoutFeature = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: true,
      reason: null,
      message: null,
    })
    wrap(<CallStart sessionKey="agent:bot:main" call={withoutFeature.call} />)
    await act(async () => undefined)
    expect(screen.queryByRole('button', { name: 'Call options' })).toBeNull()
    cleanup()

    setServerFeatures(undefined)
    const oldServer = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: true,
      reason: null,
      message: null,
    })
    wrap(<CallStart sessionKey="agent:bot:main" call={oldServer.call} />)
    await act(async () => undefined)
    expect(screen.queryByRole('button', { name: 'Call options' })).toBeNull()
    cleanup()

    setServerFeatures(['voice-call-duplex'])
    const noProvider = fakeCall(CALL_IDLE)
    wrap(<CallStart sessionKey="agent:bot:main" call={noProvider.call} />)
    await act(async () => undefined)
    expect(screen.queryByRole('button', { name: 'Call options' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start call' })).toBeTruthy()
    cleanup()
  })

  it('reads status when the menu opens, disables while loading, and starts the local model call', async () => {
    setServerFeatures(['voice-call-duplex'])
    let resolveStatus: (status: VoiceCallDuplexStatus) => void = () => undefined
    const pending = new Promise<VoiceCallDuplexStatus>((resolve) => {
      resolveStatus = resolve
    })
    const fake = withDuplexStatus(fakeCall(CALL_IDLE), () => pending)
    wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:bot:main')
    act(() => {
      fake.set(CALL_IDLE)
    })

    const menu = await openModeMenu()
    expect(fake.duplexStatus).toHaveBeenCalledOnce()
    expect(within(menu).getByRole('menuitem', { name: 'Default call' })).toBeTruthy()
    const local = within(menu).getByRole('menuitem', { name: /Local voice model/ })
    expect(local.getAttribute('aria-disabled')).toBe('true')
    expect(within(local).getByText('Checking availability…')).toBeTruthy()
    fireEvent.click(local)
    expect(fake.start).toHaveBeenCalledOnce()

    await act(async () => {
      resolveStatus({ available: true, reason: null, message: null })
    })
    expect(local.getAttribute('aria-disabled')).toBeNull()
    expect(within(local).getByText('Available')).toBeTruthy()
    fireEvent.click(local)
    expect(fake.start).toHaveBeenLastCalledWith('agent:bot:main', 'duplex')
  })

  it('starts the default call from the menu and does not remember the duplex choice', async () => {
    setServerFeatures(['voice-call-duplex'])
    const fake = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: true,
      reason: null,
      message: null,
    })
    wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    await act(async () => undefined)
    let menu = await openModeMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Default call' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:bot:main')
    act(() => {
      fake.set(CALL_IDLE)
    })

    await act(async () => undefined)
    menu = await openModeMenu()
    expect(fake.duplexStatus).toHaveBeenCalledTimes(2)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Local voice model/ }))
    expect(fake.start).toHaveBeenLastCalledWith('agent:bot:main', 'duplex')
    await act(async () => {
      await fake.end()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    expect(fake.start).toHaveBeenLastCalledWith('agent:bot:main')
    expect(fake.start.mock.calls.at(-1)).toHaveLength(1)
  })

  it('disables the local model call with each known reason in English and Korean', async () => {
    const cases = [
      [
        'not_configured',
        'Classify Server has no local voice model settings.',
        'Classify Server에 로컬 음성 모델 설정이 없어요.',
      ],
      [
        'not_installed',
        'The local voice model is not installed.',
        '로컬 음성 모델이 설치되지 않았어요.',
      ],
      [
        'disabled',
        'The local voice model is turned off after a cleanup failed.',
        '정리 작업이 실패해서 로컬 음성 모델이 꺼져 있어요.',
      ],
      [
        'release_failed',
        'The local voice model could not restore the GPU.',
        '로컬 음성 모델이 GPU를 되돌리지 못했어요.',
      ],
      [
        'busy',
        'The GPU or the local voice model is busy.',
        'GPU나 로컬 음성 모델이 사용 중이에요.',
      ],
      ['starting', 'The local voice model is starting.', '로컬 음성 모델을 시작하는 중이에요.'],
      [
        'health_failed',
        'The local voice model health check failed.',
        '로컬 음성 모델 상태 확인에 실패했어요.',
      ],
      [
        'start_failed',
        'The local voice model failed to start.',
        '로컬 음성 모델을 시작하지 못했어요.',
      ],
      [
        'runtime_failed',
        'The local voice model stopped during a call.',
        '통화 중에 로컬 음성 모델이 멈췄어요.',
      ],
    ] as const
    for (const language of ['en', 'ko'] as const) {
      setCurrentLanguage(language)
      for (const [reason, en, ko] of cases) {
        cleanup()
        setServerFeatures(['voice-call-duplex'])
        const fake = withDuplexStatus(fakeCall(CALL_IDLE), {
          available: false,
          reason,
          message: 'server message',
        })
        wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
        await act(async () => undefined)
        const menu = await openModeMenu(language === 'en' ? 'Call options' : '통화 옵션')
        const local = within(menu).getByRole('menuitem', {
          name: /Local voice model|로컬 음성 모델/,
        })
        expect(local.getAttribute('aria-disabled')).toBe('true')
        expect(within(local).getByText(language === 'en' ? en : ko)).toBeTruthy()
        fireEvent.click(local)
        expect(fake.start).not.toHaveBeenCalled()
      }
    }
  })

  it('uses the server message then a generic text for unknown reasons, and reports a failed check', async () => {
    setServerFeatures(['voice-call-duplex'])
    let fake = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: false,
      reason: 'brand_new_reason',
      message: 'A reason from the server.',
    })
    let view = wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    await act(async () => undefined)
    let menu = await openModeMenu()
    let local = within(menu).getByRole('menuitem', { name: /Local voice model/ })
    expect(within(local).getByText('A reason from the server.')).toBeTruthy()
    view.unmount()
    cleanup()

    setServerFeatures(['voice-call-duplex'])
    fake = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: false,
      reason: 'brand_new_reason',
      message: null,
    })
    view = wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    await act(async () => undefined)
    menu = await openModeMenu()
    local = within(menu).getByRole('menuitem', { name: /Local voice model/ })
    expect(within(local).getByText('The local voice model is not available.')).toBeTruthy()
    view.unmount()
    cleanup()

    setServerFeatures(['voice-call-duplex'])
    const failed = fakeCall(CALL_IDLE)
    ;(failed.call as SharedCall).duplexStatus = vi.fn(async () => ({
      ok: false as const,
      code: 'offline' as const,
      error: 'offline',
    }))
    view = wrap(<CallStart sessionKey="agent:bot:main" call={failed.call} />)
    await act(async () => undefined)
    menu = await openModeMenu()
    local = within(menu).getByRole('menuitem', { name: /Local voice model/ })
    expect(local.getAttribute('aria-disabled')).toBe('true')
    expect(within(local).getByText('Couldn’t check the local voice model.')).toBeTruthy()
    fireEvent.click(local)
    expect(failed.start).not.toHaveBeenCalled()
    view.unmount()
  })

  it('labels the mode menu in Korean', async () => {
    setCurrentLanguage('ko')
    setServerFeatures(['voice-call-duplex'])
    const fake = withDuplexStatus(fakeCall(CALL_IDLE), {
      available: true,
      reason: null,
      message: null,
    })
    wrap(<CallStart sessionKey="agent:bot:main" call={fake.call} />)
    await act(async () => undefined)
    const trigger = screen.getByRole('button', { name: '통화 옵션' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    await act(async () => undefined)
    const menu = screen.getByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: '기본 통화' })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: /로컬 음성 모델/ })).toBeTruthy()
  })
})

describe('duplex call bar', () => {
  it('shows preparation progress and the generic text for an unknown phase', () => {
    const cases = [
      ['checking', 'Checking the local voice model…'],
      ['acquiring', 'Preparing the GPU for the local voice model…'],
      ['loading', 'Loading the local voice model…'],
      ['ready', 'Local voice model ready'],
      ['failed', 'The local voice model could not start.'],
      ['warming-up', 'Preparing the local voice model…'],
    ] as const
    for (const [phase, text] of cases) {
      bar(active({ phase: 'starting', prepare: { phase } }))
      expect(screen.getByRole('status').textContent).toBe(text)
      cleanup()
    }
  })

  it('shows the active mode label, streamed reply text, and fallback message', () => {
    bar(
      active({
        mode: 'duplex',
        turn: 1,
        replyText: 'Hello from the local model.',
      }),
    )
    expect(screen.getByText('Local voice model')).toBeTruthy()
    expect(screen.getByText('Hello from the local model.')).toBeTruthy()
    cleanup()

    bar(
      active({
        mode: 'default',
        fallback: {
          reason: 'runtime_failed',
          message: 'The local voice model stopped.',
        },
      }),
    )
    expect(screen.getByText('Default call')).toBeTruthy()
    expect(
      screen.getByText('The local voice model stopped during a call. Using the default call mode.'),
    ).toBeTruthy()
    expect(screen.queryByText('Hello from the local model.')).toBeNull()
    cleanup()

    bar(active({ mode: 'default', fallback: { reason: 'busy', message: '' } }))
    expect(
      screen.getByText('The GPU or the local voice model is busy. Using the default call mode.'),
    ).toBeTruthy()
    cleanup()
  })

  it('shows preparation, mode, and fallback text in Korean', () => {
    setCurrentLanguage('ko')
    bar(active({ phase: 'starting', prepare: { phase: 'loading' } }))
    expect(screen.getByRole('status').textContent).toBe('로컬 음성 모델을 불러오는 중…')
    cleanup()

    bar(active({ mode: 'duplex', turn: 1 }))
    expect(screen.getByText('로컬 음성 모델')).toBeTruthy()
    cleanup()

    bar(
      active({
        mode: 'default',
        fallback: { reason: 'busy', message: '' },
      }),
    )
    expect(screen.getByText('기본 통화')).toBeTruthy()
    expect(
      screen.getByText('GPU나 로컬 음성 모델이 사용 중이에요. 기본 통화 모드로 연결할게요.'),
    ).toBeTruthy()
  })
})

describe('composer call bar', () => {
  it('shows the elapsed timer in m:ss and hides it on failure', () => {
    const handlers = { onMute: () => undefined, onEnd: () => undefined, onRetry: () => undefined }
    wrap(<CallBarView state={active({ startedAt: 1_000 })} now={19_000} {...handlers} />)
    const timer = document.querySelector('.call-bar-timer')
    expect(timer?.textContent).toBe('0:18')
    expect(timer?.getAttribute('aria-label')).toBe('Call duration 0:18')
    expect(screen.getByRole('status').textContent).toBe('Listening…')
    cleanup()

    wrap(
      <CallBarView
        state={{ ...CALL_IDLE, failure: { kind: 'outdated' } }}
        now={19_000}
        {...handlers}
      />,
    )
    expect(document.querySelector('.call-bar-timer')).toBeNull()
  })

  it('offers mute, transcript, and hangup controls with pressed states', () => {
    const onMute = vi.fn()
    const onEnd = vi.fn()
    const onToggleTranscript = vi.fn()
    const onRetry = vi.fn()
    wrap(
      <CallBarView
        state={active({ startedAt: 1_000 })}
        now={19_000}
        onMute={onMute}
        onEnd={onEnd}
        onRetry={onRetry}
        transcriptOpen
        onToggleTranscript={onToggleTranscript}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(onMute).toHaveBeenCalledExactlyOnceWith(true)
    const transcript = screen.getByRole('button', { name: 'Hide transcript' })
    expect(transcript.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(transcript)
    expect(onToggleTranscript).toHaveBeenCalledOnce()
    const end = screen.getByRole('button', { name: 'End call' })
    expect(end.classList.contains('call-bar-hangup')).toBe(true)
    fireEvent.click(end)
    expect(onEnd).toHaveBeenCalledOnce()
    cleanup()

    wrap(
      <CallBarView
        state={active({ startedAt: 1_000 })}
        now={19_000}
        onMute={onMute}
        onEnd={onEnd}
        onRetry={onRetry}
        transcriptOpen={false}
        onToggleTranscript={onToggleTranscript}
      />,
    )
    expect(
      screen.getByRole('button', { name: 'Show transcript' }).getAttribute('aria-pressed'),
    ).toBe('false')
  })

  it('labels the timer and transcript controls in Korean', () => {
    setCurrentLanguage('ko')
    wrap(
      <CallBarView
        state={active({ startedAt: 1_000 })}
        now={19_000}
        onMute={() => undefined}
        onEnd={() => undefined}
        onRetry={() => undefined}
        transcriptOpen={false}
        onToggleTranscript={() => undefined}
      />,
    )
    expect(screen.getByText('0:18').getAttribute('aria-label')).toBe('통화 시간 0:18')
    expect(screen.getByRole('button', { name: '대화 내용 보기' })).toBeTruthy()
  })

  it('offers a return control in another chat and keeps retry on the call chat', () => {
    const fake = fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main')
    const onReturn = vi.fn()
    wrap(
      <CallBar
        sessionKey="agent:research:main"
        call={fake.call}
        onReturn={onReturn}
        returnName="Chief of Staff"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Return to Chief of Staff' }))
    expect(onReturn).toHaveBeenCalledOnce()
    act(() => {
      fake.set({ ...CALL_IDLE, failure: { kind: 'disconnected', error: 'offline' } })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:chief:main')
  })

  it('hides the return control in the call chat', () => {
    const fake = fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main')
    wrap(<CallBar sessionKey="agent:chief:main" call={fake.call} onReturn={() => undefined} />)
    expect(screen.queryByRole('button', { name: /Return to/ })).toBeNull()
  })
})

describe('starting another call', () => {
  it('asks to end the current call before switching chats', async () => {
    const fake = fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main')
    wrap(
      <CallStart
        sessionKey="agent:research:main"
        call={fake.call}
        otherCallName="Chief of Staff"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('End the current call and start a new one?')).toBeTruthy()
    expect(within(dialog).getByText(/Chief of Staff/)).toBeTruthy()
    expect(fake.end).not.toHaveBeenCalled()
    expect(fake.start).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'End and switch' }))
    })
    await waitFor(() => expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:research:main'))
    expect(fake.end).toHaveBeenCalledOnce()
  })

  it('keeps the duplex choice after switching chats', async () => {
    setServerFeatures(['voice-call-duplex'])
    const fake = withDuplexStatus(fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main'), {
      available: true,
      reason: null,
      message: null,
    })
    wrap(
      <CallStart
        sessionKey="agent:research:main"
        call={fake.call}
        otherCallName="Chief of Staff"
      />,
    )
    await act(async () => undefined)
    const menu = await openModeMenu()
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Local voice model/ }))
    const dialog = screen.getByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'End and switch' }))
    })
    await waitFor(() =>
      expect(fake.start).toHaveBeenCalledExactlyOnceWith('agent:research:main', 'duplex'),
    )
    expect(fake.end).toHaveBeenCalledOnce()
  })

  it('cancels the switch without ending the current call', () => {
    const fake = fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main')
    wrap(<CallStart sessionKey="agent:research:main" call={fake.call} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    const dialog = screen.getByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fake.end).not.toHaveBeenCalled()
    expect(fake.start).not.toHaveBeenCalled()
  })

  it('labels the switch prompt in Korean', () => {
    setCurrentLanguage('ko')
    const fake = fakeCall(active({ startedAt: 1_000 }), 'agent:chief:main')
    wrap(<CallStart sessionKey="agent:research:main" call={fake.call} />)
    fireEvent.click(screen.getByRole('button', { name: '통화 시작' }))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('지금 통화를 끝내고 새 통화를 시작할까요?')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '끝내고 전환' })).toBeTruthy()
  })
})

describe('floating call card', () => {
  it('shows both avatars and waveforms, live bubbles, and the active speaker', () => {
    const { container } = wrap(
      <CallCardView
        state={active({
          phase: 'speaking',
          turn: 1,
          partial: 'What is on my calendar?',
          replyText: 'You have a design review at 10.',
          startedAt: 1_000,
        })}
        botName="Chief of Staff"
        botId="chief"
        now={19_000}
        transcriptOpen
      />,
    )
    expect(container.querySelector('.call-card-bot .avatar')).toBeTruthy()
    expect(container.querySelector('.call-card-user-avatar')).toBeTruthy()
    expect(
      container.querySelector(".call-wave[data-tone='bot']")?.getAttribute('data-active'),
    ).toBe('true')
    expect(
      container.querySelector(".call-wave[data-tone='user']")?.getAttribute('data-active'),
    ).toBe('false')
    expect(screen.getByText('Speaking…')).toBeTruthy()
    expect(screen.getByText('0:18')).toBeTruthy()
    expect(screen.getByText('What is on my calendar?')).toBeTruthy()
    expect(screen.getByText('You have a design review at 10.')).toBeTruthy()
  })

  it('lights the user waveform while listening and stills both when muted', () => {
    const first = wrap(
      <CallCardView
        state={active({ phase: 'listening', partial: 'Hello' })}
        botName="Chief of Staff"
      />,
    )
    expect(
      first.container.querySelector(".call-wave[data-tone='user']")?.getAttribute('data-active'),
    ).toBe('true')
    expect(
      first.container.querySelector(".call-wave[data-tone='bot']")?.getAttribute('data-active'),
    ).toBe('false')
    cleanup()

    const muted = wrap(
      <CallCardView state={active({ phase: 'listening', muted: true })} botName="Chief of Staff" />,
    )
    expect(screen.getByText('Muted')).toBeTruthy()
    expect(
      muted.container.querySelector(".call-wave[data-tone='user']")?.getAttribute('data-active'),
    ).toBe('false')
    expect(
      muted.container.querySelector(".call-wave[data-tone='bot']")?.getAttribute('data-active'),
    ).toBe('false')
  })

  it('shows the Messaged step when working is handed over', () => {
    wrap(
      <CallCardView
        state={active({ phase: 'working', turn: 1, messaged: 'Research Worker' })}
        botName="Chief of Staff"
      />,
    )
    expect(screen.getByText('Messaged Research Worker')).toBeTruthy()
    cleanup()

    wrap(<CallCardView state={active({ phase: 'working', turn: 1 })} botName="Chief of Staff" />)
    expect(screen.getByText('Messaged Chief of Staff')).toBeTruthy()
  })

  it('hides the live bubbles when the transcript is off', () => {
    wrap(
      <CallCardView
        state={active({
          phase: 'speaking',
          turn: 1,
          partial: 'What is on my calendar?',
          replyText: 'You have a design review at 10.',
        })}
        botName="Chief of Staff"
        transcriptOpen={false}
      />,
    )
    expect(screen.queryByText('What is on my calendar?')).toBeNull()
    expect(screen.queryByText('You have a design review at 10.')).toBeNull()
    expect(screen.getByText('Speaking…')).toBeTruthy()
  })

  it('offers a return control from another chat', () => {
    const onReturn = vi.fn()
    wrap(
      <CallCardView
        state={active({ phase: 'listening' })}
        botName="Chief of Staff"
        otherChat
        onReturn={onReturn}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Return to Chief of Staff' }))
    expect(onReturn).toHaveBeenCalledOnce()
  })

  it('toggles the live bubbles from the composer transcript control', () => {
    const fake = fakeCall(
      active({
        phase: 'speaking',
        turn: 1,
        partial: 'What is on my calendar?',
        replyText: 'You have a design review at 10.',
        startedAt: 1_000,
      }),
      'agent:chief:main',
    )
    wrap(
      <>
        <CallCard sessionKey="agent:chief:main" botName="Chief of Staff" call={fake.call} />
        <CallBar sessionKey="agent:chief:main" call={fake.call} />
      </>,
    )
    expect(document.querySelectorAll('.call-card-bubble')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Hide transcript' }))
    expect(document.querySelectorAll('.call-card-bubble')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Show transcript' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show transcript' }))
    expect(document.querySelectorAll('.call-card-bubble')).toHaveLength(2)
  })

  it('labels the card, return control, and messaged step in Korean', () => {
    setCurrentLanguage('ko')
    const onReturn = vi.fn()
    wrap(
      <CallCardView
        state={active({ phase: 'working', turn: 1 })}
        botName="Chief"
        otherChat
        onReturn={onReturn}
      />,
    )
    expect(screen.getByRole('region', { name: '음성 통화 대화' })).toBeTruthy()
    expect(screen.getByText('Chief에게 전달했어요')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Chief 대화로 돌아가기' }))
    expect(onReturn).toHaveBeenCalledOnce()
  })
})

describe('sidebar call indicator', () => {
  it('shows the running call and returns to its chat', () => {
    const onReturn = vi.fn()
    wrap(<CallIndicator botName="Chief of Staff" onReturn={onReturn} />)
    const button = screen.getByRole('button', {
      name: 'Voice call in progress with Chief of Staff',
    })
    expect(within(button).getByText('Voice call in progress')).toBeTruthy()
    expect(within(button).getByText('Chief of Staff')).toBeTruthy()
    fireEvent.click(button)
    expect(onReturn).toHaveBeenCalledOnce()
    cleanup()

    setCurrentLanguage('ko')
    wrap(<CallIndicator botName="Chief of Staff" onReturn={onReturn} />)
    expect(
      screen.getByRole('button', { name: 'Chief of Staff 봇과 음성 통화 진행 중' }),
    ).toBeTruthy()
    cleanup()

    wrap(<CallIndicator rail onReturn={onReturn} />)
    expect(screen.getByRole('button', { name: '음성 통화 진행 중' })).toBeTruthy()
  })
})

describe('team calls', () => {
  const TEAM_KEY = 'agent:chief:group-conv-launch-desk'

  it('starts on the team session key and asks before replacing another team call', async () => {
    const fake = fakeCall(CALL_IDLE)
    wrap(<CallStart sessionKey={TEAM_KEY} call={fake.call} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    expect(fake.start).toHaveBeenCalledExactlyOnceWith(TEAM_KEY)
    cleanup()

    const running = fakeCall(active({ startedAt: 1_000 }), TEAM_KEY)
    wrap(
      <CallStart
        sessionKey="agent:research:group-lab"
        call={running.call}
        otherCallName="Chief of Staff"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Start call' }))
    const dialog = screen.getByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'End and switch' }))
    })
    await waitFor(() =>
      expect(running.start).toHaveBeenCalledExactlyOnceWith('agent:research:group-lab'),
    )
    expect(running.end).toHaveBeenCalledOnce()
  })

  it('shows the leader and team context in the card and bar and returns from another chat', () => {
    const onReturn = vi.fn()
    wrap(
      <CallCardView
        state={active({ phase: 'listening' })}
        botName="Chief of Staff"
        botId="chief"
        teamName="Launch desk"
        otherChat
        onReturn={onReturn}
      />,
    )
    const card = screen.getByRole('region', { name: 'Voice call in Launch desk' })
    expect(within(card).getByText('Call with Chief of Staff in Launch desk')).toBeTruthy()
    expect(card.querySelector('.call-card-bot .avatar')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Return to Chief of Staff' }))
    expect(onReturn).toHaveBeenCalledOnce()
    cleanup()

    const onBarReturn = vi.fn()
    wrap(
      <CallBarView
        state={active({ phase: 'listening', startedAt: 1_000 })}
        onMute={() => undefined}
        onEnd={() => undefined}
        onRetry={() => undefined}
        onReturn={onBarReturn}
        otherChat
        returnName="Chief of Staff"
        teamName="Launch desk"
      />,
    )
    const barRegion = screen.getByRole('region', { name: 'Voice call in Launch desk' })
    expect(within(barRegion).getByText('Team Launch desk')).toBeTruthy()
    fireEvent.click(within(barRegion).getByRole('button', { name: 'Return to Chief of Staff' }))
    expect(onBarReturn).toHaveBeenCalledOnce()
    cleanup()

    setCurrentLanguage('ko')
    wrap(
      <CallCardView
        state={active({ phase: 'listening' })}
        botName="Chief"
        teamName="Launch desk"
      />,
    )
    expect(screen.getByText('Launch desk의 Chief 봇과의 통화')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Launch desk 음성 통화' })).toBeTruthy()
  })

  it('shows the leader and team in the sidebar indicator and labels it in Korean', () => {
    const onReturn = vi.fn()
    wrap(<CallIndicator botName="Chief of Staff" teamName="Launch desk" onReturn={onReturn} />)
    const button = screen.getByRole('button', {
      name: 'Voice call in progress with Chief of Staff in Launch desk',
    })
    expect(within(button).getByText('Chief of Staff · Launch desk')).toBeTruthy()
    fireEvent.click(button)
    expect(onReturn).toHaveBeenCalledOnce()
    cleanup()

    setCurrentLanguage('ko')
    wrap(<CallIndicator botName="Chief of Staff" teamName="Launch desk" onReturn={onReturn} />)
    expect(
      screen.getByRole('button', { name: 'Launch desk의 Chief of Staff 봇과 음성 통화 진행 중' }),
    ).toBeTruthy()
    expect(screen.getByText('Chief of Staff · Launch desk')).toBeTruthy()
  })
})
