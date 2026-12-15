// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { UpdateSettings } from './UpdateSettings'

afterEach(cleanup)

describe('UpdateSettings', () => {
  it('keeps the version notice without automatic checks or a feedback row', () => {
    render(<UpdateSettings />)
    expect(screen.getByText('Unavailable in the browser preview')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull()
  })
})
