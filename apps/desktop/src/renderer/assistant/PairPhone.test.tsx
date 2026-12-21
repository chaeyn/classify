// @vitest-environment jsdom
import { formatAddressPairingLink, formatPairingLink } from '@chaeyn/maru-protocol'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerDevicePairingResult } from '../../shared/server-devices'
import { PairPhone } from './PairPhone'

afterEach(() => {
  cleanup()
  delete (window as { maru?: unknown }).maru
  vi.useRealTimers()
})

const ADDRESS = 'wss://maru.example.com'

function expiresInTenMinutes(): string {
  return new Date(Date.now() + 10 * 60_000).toISOString()
}

function addressLink(code: string, name = 'iPhone', address = ADDRESS): string {
  return formatAddressPairingLink({ address, code, name }, { scheme: 'classify' })
}

const KEY_LINK = formatPairingLink(
  {
    server: 'abcdefghijklmnopqrstuvwxyz',
    publicKey: 'MCowBQYDK2VwAyEA',
    relay: 'https://relay.example.com',
    code: 'ABCDE-FGHJK',
    name: 'iPhone',
  },
  { scheme: 'classify' },
)

describe('Pair a phone', () => {
  it('creates an address code for the prefilled address and shows a local SVG QR', async () => {
    const writeText = vi.fn(async () => undefined)
    ;(window as { maru?: unknown }).maru = { clipboard: { writeText } }
    const link = addressLink('ABCDE-FGHJK')
    const createPairing = vi.fn(
      async (): Promise<ServerDevicePairingResult> => ({
        ok: true,
        kind: 'address',
        expiresAt: expiresInTenMinutes(),
        link,
      }),
    )
    render(
      <PairPhone
        api={{ createPairing }}
        disabled={false}
        prefill={ADDRESS}
      />,
    )

    expect(screen.getByText('Pair a phone')).toBeTruthy()
    expect(
      (screen.getByRole('textbox', { name: 'Device name' }) as HTMLInputElement).value,
    ).toBe('iPhone')
    expect(
      (
        screen.getByRole('textbox', {
          name: 'Server address for the phone',
        }) as HTMLInputElement
      ).value,
    ).toBe(ADDRESS)
    const qr = await screen.findByRole('img', { name: 'Pairing QR code' })
    expect(qr.tagName.toLowerCase()).toBe('svg')
    expect(qr.querySelector('path')?.getAttribute('d')).toBeTruthy()
    expect(createPairing).toHaveBeenCalledWith({ name: 'iPhone', address: ADDRESS })
    expect(screen.getByText(link)).toBeTruthy()
    expect(screen.getByText(/^Code expires in /)).toBeTruthy()
    expect(screen.queryByText(/This link uses a Connect key/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(link))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('makes a new code from the edited name and address', async () => {
    let issued = 0
    const createPairing = vi.fn(
      async (input: { name: string; address?: string }): Promise<ServerDevicePairingResult> => {
        issued += 1
        const code = issued === 1 ? 'ABCDE-FGHJK' : 'FGHJK-MNPQR'
        return {
          ok: true,
          kind: 'address',
          expiresAt: expiresInTenMinutes(),
          link: addressLink(code, input.name, input.address ?? ADDRESS),
        }
      },
    )
    render(<PairPhone api={{ createPairing }} disabled={false} prefill={ADDRESS} />)
    await screen.findByRole('img', { name: 'Pairing QR code' })

    fireEvent.change(screen.getByRole('textbox', { name: 'Device name' }), {
      target: { value: 'Pixel' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Server address for the phone' }), {
      target: { value: 'wss://phone.example.com' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New code' }))
    })

    expect(createPairing).toHaveBeenLastCalledWith({
      name: 'Pixel',
      address: 'wss://phone.example.com',
    })
    expect(await screen.findByText(/c=FGHJK-MNPQR/)).toBeTruthy()
  })

  it('explains that a key link needs an address for current phone builds', async () => {
    const createPairing = vi.fn(
      async (): Promise<ServerDevicePairingResult> => ({
        ok: true,
        kind: 'key',
        expiresAt: expiresInTenMinutes(),
        link: KEY_LINK,
      }),
    )
    render(<PairPhone api={{ createPairing }} disabled={false} />)

    await screen.findByRole('img', { name: 'Pairing QR code' })
    expect(createPairing).toHaveBeenCalledWith({ name: 'iPhone' })
    expect(screen.getByText(KEY_LINK)).toBeTruthy()
    expect(screen.getByText(/This link uses a Connect key/)).toBeTruthy()
    expect(screen.getByText(/enter a server address above/)).toBeTruthy()
  })

  it('counts down to expiry and offers a new code after it expires', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'))
    let issued = 0
    const createPairing = vi.fn(
      async (): Promise<ServerDevicePairingResult> => {
        issued += 1
        return {
          ok: true,
          kind: 'address',
          expiresAt: expiresInTenMinutes(),
          link: addressLink(issued === 1 ? 'ABCDE-FGHJK' : 'FGHJK-MNPQR'),
        }
      },
    )
    render(<PairPhone api={{ createPairing }} disabled={false} prefill={ADDRESS} />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByText('Code expires in 10:00')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    expect(screen.getByText('Code expires in 8:59')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9 * 60_000)
    })
    expect(screen.getByText('This code expired. Create a new code.')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Pairing QR code' })).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New code' }))
    })
    expect(createPairing).toHaveBeenCalledTimes(2)
    expect(await screen.findByText(/c=FGHJK-MNPQR/)).toBeTruthy()
    expect(screen.getByText('Code expires in 10:00')).toBeTruthy()
  })

  it('keeps creation off for invalid fields and marks them invalid', async () => {
    const createPairing = vi.fn(
      async (): Promise<ServerDevicePairingResult> => ({
        ok: true,
        kind: 'key',
        expiresAt: expiresInTenMinutes(),
        link: KEY_LINK,
      }),
    )
    render(<PairPhone api={{ createPairing }} disabled={false} />)
    await screen.findByRole('img', { name: 'Pairing QR code' })
    const name = screen.getByRole('textbox', { name: 'Device name' })
    const address = screen.getByRole('textbox', { name: 'Server address for the phone' })
    const button = () => screen.getByRole('button', { name: 'New code' }) as HTMLButtonElement

    fireEvent.change(name, { target: { value: '   ' } })
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(button().disabled).toBe(true)

    fireEvent.change(name, { target: { value: 'iPhone' } })
    fireEvent.change(address, { target: { value: 'https://maru.example.com' } })
    expect(address.getAttribute('aria-invalid')).toBe('true')
    expect(button().disabled).toBe(true)

    fireEvent.change(address, { target: { value: ADDRESS } })
    expect(address.getAttribute('aria-invalid')).not.toBe('true')
    expect(button().disabled).toBe(false)
  })

  it('shows a clear error and a create button when no code was made', async () => {
    const createPairing = vi.fn(
      async (): Promise<ServerDevicePairingResult> => ({
        ok: false,
        reason: 'no-relay',
        error: 'Classify Server has no relay.',
      }),
    )
    render(<PairPhone api={{ createPairing }} disabled={false} />)

    expect(
      await screen.findByText(
        'This server has no Connect relay. Enter a server address for the phone.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create code' })).toBeTruthy()
  })

  it('waits for the server to reconnect while offline', () => {
    const createPairing = vi.fn()
    render(<PairPhone api={{ createPairing }} disabled={true} prefill={ADDRESS} />)

    expect(
      screen.getByText('Classify Server is not connected. Reconnect to pair a phone.'),
    ).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Create code' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(createPairing).not.toHaveBeenCalled()
  })
})
