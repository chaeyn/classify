/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopLivePane } from './DesktopLivePane'

afterEach(() => {
  cleanup()
})

describe('DesktopLivePane', () => {
  it('takes over and hands the desktop back', async () => {
    const takeover = vi.fn(async () => ({ ok: true as const, url: '', paused: true }))
    const handback = vi.fn(async () => ({ ok: true as const, url: '', paused: false }))
    Object.defineProperty(window, 'classify', {
      configurable: true,
      value: {
        linuxDesktop: {
          view: async () => ({
            ok: true,
            url: 'http://127.0.0.1:8787/desktop/bot-1/view/',
            paused: false,
          }),
          takeover,
          handback,
        },
      },
    })
    render(<DesktopLivePane paneId="pane-1" refValue="desktop:bot-1" />)
    expect(await screen.findByTitle('Desktop')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
    expect(await screen.findByRole('button', { name: 'Hand back' })).toBeTruthy()
    await vi.waitFor(() => expect(takeover).toHaveBeenCalledWith('bot-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Hand back' }))
    await vi.waitFor(() => expect(handback).toHaveBeenCalledWith('bot-1'))
  })
})
