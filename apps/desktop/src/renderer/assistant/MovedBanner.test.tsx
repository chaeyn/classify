// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerApi } from '../../shared/connection'
import { MovedBanner } from './MovedBanner'

afterEach(cleanup)

const AT = '2026-01-02T03:04:05.000Z'

function api(move: ClassifyServerApi['move']): ClassifyServerApi {
  return {
    get: vi.fn(),
    pair: vi.fn(),
    remove: vi.fn(),
    move,
    onChange: () => () => undefined,
  }
}

describe('the moved banner', () => {
  it('says where Maru moved and switches only on the press', async () => {
    const move = vi.fn<ClassifyServerApi['move']>(async () => ({
      ok: false,
      error: 'The server does not know this device. Pair it again.',
    }))
    render(
      <MovedBanner
        moved={{ name: 'Home server', address: 'wss://classify.example.com', at: AT }}
        api={api(move)}
        onChooseReach={vi.fn()}
      />,
    )
    expect(screen.getByText('Classify moved to Home server on 2026-01-02.')).toBeTruthy()
    expect(move).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch' }))
    })

    expect(move).toHaveBeenCalledWith({ kind: 'address', url: 'wss://classify.example.com' })
    expect(screen.getByText(/does not know this device/)).toBeTruthy()
  })

  it('asks how to reach a main device that moved behind ssh', () => {
    const move = vi.fn()
    const choose = vi.fn()
    render(
      <MovedBanner
        moved={{ name: 'Home server', address: null, at: AT }}
        api={api(move)}
        onChooseReach={choose}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Switch' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Choose how to reach it' }))
    expect(choose).toHaveBeenCalled()
    expect(move).not.toHaveBeenCalled()
  })
})
