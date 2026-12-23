// @vitest-environment jsdom
import * as Tooltip from '@radix-ui/react-tooltip'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_LOCATION, sessionKey, type RunId, type SessionKey } from '../../shared/runs'
import { WatchingPill } from './WatchingPill'
import { WATCHING_PILL_COMPACT_MAX_PX } from './watchingPillChrome'

const key = sessionKey({
  kind: 'run',
  location: LOCAL_LOCATION,
  id: 'train-eval' as RunId,
})

type ObserverBox = {
  callback: ResizeObserverCallback
}

let observers: ObserverBox[] = []

beforeEach(() => {
  observers = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.push(this)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Object.assign(window, {
    classify: {
      runs: {
        setControl: vi.fn(
          async (_sessionKey: SessionKey, control: 'watching' | 'control') => control,
        ),
      },
    },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Wrapper({ children }: { children: ReactNode }) {
  return <Tooltip.Provider>{children}</Tooltip.Provider>
}

function renderPill(paneWidth: number, control: 'watching' | 'control' = 'watching') {
  const onChange = vi.fn()
  const view = render(
    <Wrapper>
      <div data-testid="pane">
        <WatchingPill
          control={control}
          request={(next) => window.classify.runs.setControl(key, next)}
          onChange={onChange}
        />
      </div>
    </Wrapper>,
  )
  const pane = screen.getByTestId('pane')
  Object.defineProperty(pane, 'clientWidth', { configurable: true, get: () => paneWidth })
  act(() => {
    for (const observer of observers) {
      observer.callback([], observer as never)
    }
  })
  return { onChange, ...view }
}

describe('WatchingPill', () => {
  it('shows the full Take control label in a wide pane', () => {
    renderPill(WATCHING_PILL_COMPACT_MAX_PX + 40)
    expect(screen.getByRole('status', { name: 'Watching' }).textContent).toContain('Watching')
    expect(screen.getByRole('button', { name: 'Take control' }).textContent).toBe('Take control')
  })

  it('shortens the action in a 240 px pane and keeps the accessible name', () => {
    renderPill(240)
    expect(screen.getByRole('status', { name: 'Watching' }).textContent).not.toContain('Watching')
    const action = screen.getByRole('button', { name: 'Take control' })
    expect(action.textContent).toBe('Control')
  })

  it('toggles control through the runs bridge', async () => {
    const { onChange } = renderPill(480)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
    })
    expect(window.classify.runs.setControl).toHaveBeenCalledWith(key, 'control')
    expect(onChange).toHaveBeenCalledWith('control')
  })
})
