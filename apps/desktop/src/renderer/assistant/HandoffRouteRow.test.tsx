/** @vitest-environment jsdom */
import { FeatureMissingError, type HandoffRoute, type RoutePart } from '@chaeyn/classify-protocol'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi, ClassifyServerView } from '../../shared/connection'
import type { HandoffApi, HandoffResult } from '../../shared/handoff'
import { HandoffRouteRow } from './HandoffRouteRow'
import { composerActivity } from './composerActivity'
import { setHandoffApi } from './handoffClient'
import { listToasts, resetToasts } from './toasts'

const study: RoutePart = {
  bot: 'study',
  name: 'Study',
  topic: 'essay outline',
  reason: 'school work belongs to Study',
  state: 'offered',
}

const research: RoutePart = {
  bot: 'research',
  name: 'Research',
  topic: 'sleep papers',
  reason: 'finding papers is Research’s job',
  state: 'offered',
}

function ask(...parts: RoutePart[]): HandoffRoute {
  return { message: 'msg-user', mode: 'ask', parts }
}

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'http://test-box.example.com:8787' },
    status: { kind: 'connected', features },
  }
  const classifyServer: Partial<ClassifyServerApi> = {
    get: async () => view,
    onChange: () => () => undefined,
  }
  Object.defineProperty(window, 'classify', {
    value: { connection: { classifyServer } },
    configurable: true,
    writable: true,
  })
}

function answering(
  result: (route: HandoffRoute) => HandoffResult<HandoffRoute>,
  route: HandoffRoute,
  onHold?: (hold: boolean) => HandoffResult<HandoffRoute>,
) {
  const api = {
    answer: vi.fn(async () => result(route)),
    undo: vi.fn(async () => result(route)),
    hold: vi.fn(async (_message: string, hold: boolean) => (onHold ? onHold(hold) : result(route))),
    setCountdown: vi.fn(async () => ({ ok: true as const, value: true })),
    setMode: vi.fn(async () => ({ ok: true as const, value: null })),
  } satisfies HandoffApi
  setHandoffApi(api)
  return api
}

function decided(route: HandoffRoute, state: RoutePart['state']): HandoffRoute {
  return { ...route, parts: route.parts.map((part) => ({ ...part, state })) }
}

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  composerActivity.set(false)
  vi.restoreAllMocks()
  cleanup()
  setHandoffApi(null)
  resetToasts()
  Reflect.deleteProperty(window, 'classify')
})

describe('hand-off row', () => {
  it('offers Hand over and Keep here, and Hand over answers the card for the message', async () => {
    const route = ask(study)
    const api = answering((sent) => ({ ok: true, value: decided(sent, 'handed') }), route)
    render(<HandoffRouteRow id="event-1" route={route} />)
    expect(screen.getByText('This fits Study better: school work belongs to Study')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hand over' }))
    expect(await screen.findByText('Handed to Study: school work belongs to Study')).toBeTruthy()
    expect(api.answer).toHaveBeenCalledWith('msg-user', 'hand')
    expect(screen.queryByRole('button', { name: 'Hand over' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('keeps the message here', async () => {
    const route = ask(study)
    const api = answering((sent) => ({ ok: true, value: decided(sent, 'kept') }), route)
    render(<HandoffRouteRow id="event-1" route={route} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep here' }))
    expect(await screen.findByText('Kept here: essay outline')).toBeTruthy()
    expect(api.answer).toHaveBeenCalledWith('msg-user', 'keep')
  })

  it('shows one line per target and one Hand over for all of them', () => {
    answering((sent) => ({ ok: true, value: sent }), ask(study, research))
    render(<HandoffRouteRow id="event-1" route={ask(study, research)} />)
    expect(screen.getByText('This fits Study better: school work belongs to Study')).toBeTruthy()
    expect(
      screen.getByText('This fits Research better: finding papers is Research’s job'),
    ).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Hand over' })).toHaveLength(1)
  })

  it('shows only the text when the server does not list handoff.answer', async () => {
    connectedTo(['hello', 'bot.list'])
    const api = answering((sent) => ({ ok: true, value: sent }), ask(study))
    render(<HandoffRouteRow id="event-1" route={ask(study)} />)
    expect(
      await screen.findByText('This fits Study better: school work belongs to Study'),
    ).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(api.answer).not.toHaveBeenCalled()
  })

  it('undoes an automatic hand-off until the reply arrives', async () => {
    const route: HandoffRoute = {
      message: 'msg-user',
      mode: 'auto',
      parts: [{ ...study, state: 'handed' }],
    }
    const api = answering((sent) => ({ ok: true, value: decided(sent, 'undone') }), route)
    const { rerender } = render(<HandoffRouteRow id="event-1" route={route} />)
    expect(screen.getByText('Handed to Study: school work belongs to Study')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Withdrawn from Study: essay outline')).toBeTruthy()
    expect(api.undo).toHaveBeenCalledWith('msg-user', 'study')

    const replied: HandoffRoute = {
      ...route,
      parts: [{ ...study, state: 'handed', replied: true }],
    }
    rerender(<HandoffRouteRow id="event-1" route={replied} />)
    expect(screen.getByText('Handed to Study: school work belongs to Study')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows the update notice when the server turns out to be older', async () => {
    const route = ask(study)
    answering(() => {
      const error = new FeatureMissingError({ side: 'server', feature: 'handoff.answer' })
      return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
    }, route)
    render(<HandoffRouteRow id="event-1" route={route} />)
    fireEvent.click(screen.getByRole('button', { name: 'Hand over' }))
    expect(
      await screen.findByText('This needs a newer Classify Server. Update Classify Server.'),
    ).toBeTruthy()
    expect(listToasts()).toEqual([])
  })

  it('reports a failed answer in a toast and keeps the buttons', async () => {
    const route = ask(study)
    answering(() => ({ ok: false, code: 'failed', error: 'hand-off already answered' }), route)
    render(<HandoffRouteRow id="event-1" route={route} />)
    fireEvent.click(screen.getByRole('button', { name: 'Hand over' }))
    await vi.waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual([
        'Couldn’t change the hand-off: hand-off already answered',
      ]),
    )
    expect(screen.getByRole('button', { name: 'Hand over' })).toBeTruthy()
  })
})

describe('hand-off countdown', () => {
  const counting = (extra: Partial<HandoffRoute> = {}): HandoffRoute => ({
    ...ask(study),
    recommendation: 'hand',
    seconds: 30,
    ...extra,
  })
  const running = counting({ expiresAt: '2099-01-01T00:00:00.000Z' })

  it('asks the server to start the countdown when rendered, even if hidden or unfocused', async () => {
    const api = answering((sent) => ({ ok: true, value: sent }), running)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    vi.mocked(document.hasFocus).mockReturnValue(false)
    render(<HandoffRouteRow id="event-1" route={counting()} />)
    await vi.waitFor(() => expect(api.hold).toHaveBeenCalledWith('msg-user', false))
    expect(await screen.findByText('Handing over to Study in 30 s')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hand over now' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keep here' })).toBeTruthy()
  })

  it('counts down on the screen', async () => {
    vi.useFakeTimers()
    try {
      const soon = counting({ expiresAt: new Date(Date.now() + 30_000).toISOString() })
      const api = answering((sent) => ({ ok: true, value: sent }), soon)
      render(<HandoffRouteRow id="event-1" route={soon} />)
      expect(screen.getByText('Handing over to Study in 30 s')).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000)
      })
      expect(screen.getByText('Handing over to Study in 26 s')).toBeTruthy()
      expect(api.hold).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the card is kept here when the recommendation is to keep it', () => {
    answering((sent) => ({ ok: true, value: sent }), running)
    render(<HandoffRouteRow id="event-1" route={{ ...running, recommendation: 'keep' }} />)
    expect(screen.getByText('Keeping it here in 30 s')).toBeTruthy()
  })

  it('pauses when the person types in the composer and resumes when they stop', async () => {
    const api = answering(
      (sent) => ({ ok: true, value: sent }),
      counting(),
      (hold) => ({ ok: true, value: hold ? counting() : running }),
    )
    render(<HandoffRouteRow id="event-1" route={running} />)
    expect(api.hold).not.toHaveBeenCalled()
    act(() => composerActivity.set(true))
    await vi.waitFor(() => expect(api.hold).toHaveBeenLastCalledWith('msg-user', true))
    act(() => composerActivity.set(false))
    await vi.waitFor(() => expect(api.hold).toHaveBeenLastCalledWith('msg-user', false))
    expect(await screen.findByText('Handing over to Study in 30 s')).toBeTruthy()
  })

  it('keeps counting while the page is hidden', () => {
    const api = answering((sent) => ({ ok: true, value: sent }), counting())
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    render(<HandoffRouteRow id="event-1" route={running} />)
    expect(screen.getByText('Handing over to Study in 30 s')).toBeTruthy()
    expect(api.hold).not.toHaveBeenCalled()
  })

  it('keeps counting while the window is unfocused', () => {
    const api = answering((sent) => ({ ok: true, value: sent }), counting())
    vi.mocked(document.hasFocus).mockReturnValue(false)
    render(<HandoffRouteRow id="event-1" route={running} />)
    expect(screen.getByText('Handing over to Study in 30 s')).toBeTruthy()
    expect(api.hold).not.toHaveBeenCalled()
  })

  it('ignores visibility and focus changes after mount', () => {
    const api = answering((sent) => ({ ok: true, value: sent }), counting())
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    render(<HandoffRouteRow id="event-1" route={running} />)
    expect(api.hold).not.toHaveBeenCalled()
    visibility.mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(api.hold).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    vi.mocked(document.hasFocus).mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(api.hold).not.toHaveBeenCalled()
    vi.mocked(document.hasFocus).mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(api.hold).not.toHaveBeenCalled()
  })

  it('sends no hold when the card unmounts', async () => {
    const api = answering((sent) => ({ ok: true, value: sent }), counting())
    const active = render(<HandoffRouteRow id="event-1" route={running} />)
    active.unmount()
    expect(api.hold).not.toHaveBeenCalled()

    const typingCard = render(<HandoffRouteRow id="event-1" route={running} />)
    act(() => composerActivity.set(true))
    await vi.waitFor(() => expect(api.hold).toHaveBeenCalledWith('msg-user', true))
    typingCard.unmount()
    expect(api.hold).toHaveBeenCalledTimes(1)
  })

  it('never starts a countdown for a card that waits for an explicit choice', () => {
    const api = answering((sent) => ({ ok: true, value: sent }), ask(study))
    render(<HandoffRouteRow id="event-1" route={ask(study)} />)
    expect(api.hold).not.toHaveBeenCalled()
    expect(screen.queryByText(/Handing over to/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Hand over' })).toBeTruthy()
  })

  it('leaves the card alone when the server does not list handoff.hold', async () => {
    connectedTo(['hello', 'bot.list', 'handoff.answer'])
    const api = answering((sent) => ({ ok: true, value: sent }), counting())
    render(<HandoffRouteRow id="event-1" route={counting()} />)
    expect(await screen.findByRole('button', { name: 'Keep here' })).toBeTruthy()
    expect(api.hold).not.toHaveBeenCalled()
  })

  it('offers Undo on a hand-over that the countdown made', () => {
    const handed: HandoffRoute = {
      ...ask(study),
      mode: 'auto',
      parts: [{ ...study, state: 'handed' }],
    }
    answering((sent) => ({ ok: true, value: sent }), handed)
    render(<HandoffRouteRow id="event-1" route={handed} />)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })
})
