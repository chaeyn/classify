// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TerminalScreen } from './TerminalScreen'

afterEach(cleanup)

describe('TerminalScreen', () => {
  it('shows an error in the pane instead of a blank terminal', () => {
    render(
      <TerminalScreen
        mount={() => undefined}
        screenReader={false}
        announcement=""
        background="#171717"
        linkMenu={null}
        dropStatus={null}
        label="Terminal"
        error="Classify Server is not paired."
      />,
    )
    expect(screen.getByRole('alert').textContent).toBe('Classify Server is not paired.')
  })
})
