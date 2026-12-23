// @vitest-environment jsdom
import type { CatchUp } from '@chaeyn/classify-protocol'
import * as Tooltip from '@radix-ui/react-tooltip'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CatchUpCard } from './CatchUpCard'
import { EMPTY_MENTION_MEMBERS, ThreadContext, type ThreadServices } from './thread-context'

afterEach(cleanup)

const view: CatchUp = {
  after: 4,
  through: 9,
  count: 5,
  source: 'model',
  done: [{ message: 'msg-6', kind: 'note', text: 'Merged the docs pull request.' }],
  decide: [
    { message: 'msg-8', kind: 'ask', text: 'Which launch date?' },
    { message: 'msg-9', kind: 'failed', text: 'Nightly tests' },
  ],
}

function show(card: CatchUp, onDismiss = vi.fn()) {
  const jumpTo = vi.fn()
  const services = {
    actions: null,
    mentionMembers: EMPTY_MENTION_MEMBERS,
    mentionTeams: EMPTY_MENTION_MEMBERS,
    artifactVersions: new Map(),
    jumpTo,
    announce: () => undefined,
  } as unknown as ThreadServices
  render(
    <Tooltip.Provider>
      <ThreadContext.Provider value={services}>
        <CatchUpCard view={card} onDismiss={onDismiss} />
      </ThreadContext.Provider>
    </Tooltip.Provider>,
  )
  return { jumpTo, onDismiss }
}

describe('CatchUpCard', () => {
  it('lists what was done and what needs a decision with the new message count', () => {
    show(view)
    const card = screen.getByRole('region', { name: 'Catch-up' })
    expect(within(card).getByText('While you were away')).toBeTruthy()
    expect(within(card).getByText('5 new messages')).toBeTruthy()
    const done = within(card).getByRole('list', { name: 'Done' })
    expect(
      within(done)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Merged the docs pull request.'])
    const decide = within(card).getByRole('list', { name: 'Needs your decision' })
    expect(
      within(decide)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Asks: Which launch date?', 'Failed: Nightly tests'])
  })

  it('jumps to the message of an item', () => {
    const { jumpTo } = show(view)
    fireEvent.click(screen.getByRole('button', { name: 'Asks: Which launch date?' }))
    expect(jumpTo).toHaveBeenCalledWith('msg-8')
  })

  it('closes with the dismiss button', () => {
    const { onDismiss } = show(view)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss catch-up' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('says nothing needs a decision when the list is empty', () => {
    show({ ...view, count: 1, done: [], decide: [] })
    expect(screen.getByText('1 new message')).toBeTruthy()
    expect(screen.getByText('Nothing needs your decision.')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })
})
