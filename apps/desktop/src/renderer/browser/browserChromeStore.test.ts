/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetBrowserChromeStore, useBrowserChrome } from './browserChromeStore'

afterEach(() => {
  cleanup()
  resetBrowserChromeStore()
  delete (window as { classify?: unknown }).classify
})

describe('browserChromeStore', () => {
  it('subscribes to history once for every consumer', async () => {
    const historyList = vi.fn(async () => [
      {
        url: 'https://example.com',
        title: 'Example',
        lastVisit: 1,
        visitCount: 1,
      },
    ])
    const defaultBrowserName = vi.fn(async () => 'Chrome')
    const onHistoryChange = vi.fn(() => () => undefined)
    ;(window as { classify?: unknown }).classify = {
      browser: { historyList, defaultBrowserName, onHistoryChange },
    }

    const first = renderHook(() => useBrowserChrome())
    const second = renderHook(() => useBrowserChrome())

    expect(historyList).toHaveBeenCalledTimes(1)
    expect(onHistoryChange).toHaveBeenCalledTimes(1)
    expect(defaultBrowserName).toHaveBeenCalledTimes(1)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(first.result.current.asideLabel).toBe('Open in Chrome')
    expect(second.result.current.history).toEqual([
      {
        url: 'https://example.com',
        title: 'Example',
        lastVisit: 1,
        visitCount: 1,
      },
    ])

    first.unmount()
    second.unmount()
  })
})
