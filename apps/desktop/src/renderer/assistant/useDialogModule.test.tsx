// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ComponentType } from 'react'
import { listToasts, resetToasts } from './toasts'
import { useDialogModule } from './useDialogModule'

type Props = { onClose(): void }

function Harness({
  request,
  load,
}: {
  request: object | null
  load: () => Promise<ComponentType<Props>>
}) {
  const Dialog = useDialogModule(request, load)
  return Dialog ? createElement(Dialog, { onClose: () => undefined }) : null
}

function Ready() {
  return <p>Settings ready</p>
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  cleanup()
  resetToasts()
  vi.useRealTimers()
})

describe('useDialogModule', () => {
  it('renders the dialog in the commit after the import resolves without advancing timers', async () => {
    vi.useFakeTimers()
    const loaded = deferred<ComponentType<Props>>()
    const load = vi.fn(() => loaded.promise)
    const { container } = render(<Harness request={{}} load={load} />)
    expect(load).toHaveBeenCalledTimes(1)
    expect(container.textContent).toBe('')
    loaded.resolve(Ready)
    await act(async () => {
      await loaded.promise
    })
    expect(vi.isFakeTimers()).toBe(true)
    expect(screen.getByText('Settings ready')).toBeTruthy()
  })

  it('loads nothing until the dialog opens and keeps the module for later opens', async () => {
    const loaded = deferred<ComponentType<Props>>()
    const load = vi.fn(() => loaded.promise)
    const { container, rerender } = render(<Harness request={null} load={load} />)
    expect(load).not.toHaveBeenCalled()
    rerender(<Harness request={{}} load={load} />)
    expect(load).toHaveBeenCalledTimes(1)
    loaded.resolve(Ready)
    await act(async () => {
      await loaded.promise
    })
    expect(screen.getByText('Settings ready')).toBeTruthy()
    rerender(<Harness request={null} load={load} />)
    expect(container.textContent).toBe('')
    rerender(<Harness request={{}} load={load} />)
    expect(screen.getByText('Settings ready')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('shows the error toast when the import fails and retries on the next open', async () => {
    const first = deferred<ComponentType<Props>>()
    const second = deferred<ComponentType<Props>>()
    const load = vi
      .fn<() => Promise<ComponentType<Props>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const { container, rerender } = render(<Harness request={{}} load={load} />)
    expect(load).toHaveBeenCalledTimes(1)
    await act(async () => {
      first.reject(new Error('offline'))
      await Promise.resolve()
    })
    expect(container.textContent).toBe('')
    expect(listToasts()).toHaveLength(1)
    expect(listToasts()[0]?.message).toBe('Couldn’t open this dialog. Try again.')
    expect(listToasts()[0]?.tone).toBe('error')

    rerender(<Harness request={{}} load={load} />)
    expect(load).toHaveBeenCalledTimes(2)
    second.resolve(Ready)
    await act(async () => {
      await second.promise
    })
    expect(screen.getByText('Settings ready')).toBeTruthy()
  })
})
