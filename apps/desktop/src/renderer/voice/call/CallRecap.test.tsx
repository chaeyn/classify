// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, VoiceCallRecap } from '../../../shared/assistant'
import { setCurrentLanguage } from '../../../shared/i18n'
import { UiProvider } from '../../assistant/ui'
import { VoiceCallRecapCard } from './CallRecap'

afterEach(() => {
  cleanup()
  setCurrentLanguage('en')
})

function wrap(ui: ReactNode) {
  return render(<UiProvider container={null}>{ui}</UiProvider>)
}

const RECAP: VoiceCallRecap = {
  callId: 'call-1',
  durationMs: 18_000,
  transcript: [
    { role: 'user', text: 'What is on my calendar today?', at: Date.parse('2027-01-02T09:00:00Z') },
    {
      role: 'assistant',
      text: 'You have a design review at 10 and lunch at noon.',
      at: Date.parse('2027-01-02T09:00:04Z'),
    },
  ],
}

function recapMessage(voiceCall: VoiceCallRecap = RECAP): Message {
  return {
    id: 'recap-1',
    role: 'assistant',
    text: '',
    timestamp: Date.parse('2027-01-02T09:00:20Z'),
    attachments: [],
    error: false,
    tool: null,
    voiceCall,
  }
}

describe('voice call recap', () => {
  it('shows the call duration and opens the turn-by-turn transcript', () => {
    wrap(<VoiceCallRecapCard message={recapMessage()} />)
    expect(screen.getByText('recap of our 0:18 voice call')).toBeTruthy()
    const open = screen.getByRole('button', { name: 'View transcript' })
    fireEvent.click(open)
    const dialog = screen.getByRole('dialog', { name: 'Voice call transcript' })
    expect(within(dialog).getByText('You')).toBeTruthy()
    expect(within(dialog).getByText('Bot')).toBeTruthy()
    expect(within(dialog).getByText('What is on my calendar today?')).toBeTruthy()
    expect(
      within(dialog).getByText('You have a design review at 10 and lunch at noon.'),
    ).toBeTruthy()
    expect(dialog.querySelectorAll('time')).toHaveLength(2)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('formats longer calls and an empty transcript', () => {
    wrap(
      <VoiceCallRecapCard
        message={recapMessage({ callId: 'call-2', durationMs: 65_000, transcript: [] })}
      />,
    )
    expect(screen.getByText('recap of our 1:05 voice call')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View transcript' }))
    const dialog = screen.getByRole('dialog', { name: 'Voice call transcript' })
    expect(within(dialog).getByText('No transcript was recorded.')).toBeTruthy()
  })

  it('renders nothing without a recap payload', () => {
    const { container } = wrap(
      <VoiceCallRecapCard message={{ ...recapMessage(), voiceCall: undefined }} />,
    )
    expect(container.textContent).toBe('')
  })

  it('shows the leader and team in a team thread recap and transcript', () => {
    wrap(
      <VoiceCallRecapCard
        message={recapMessage({
          ...RECAP,
          callId: 'call-team',
          startedAt: Date.parse('2027-01-02T09:00:00Z'),
          endedAt: Date.parse('2027-01-02T09:00:18Z'),
          durationSeconds: 18,
        })}
        team={{ team: 'Launch desk', leader: 'Chief of Staff' }}
      />,
    )
    expect(screen.getByText('Call with Chief of Staff in Launch desk')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View transcript' }))
    const dialog = screen.getByRole('dialog', { name: 'Voice call transcript' })
    expect(within(dialog).getByText('Chief of Staff')).toBeTruthy()
    expect(within(dialog).queryByText('Bot')).toBeNull()
    expect(
      within(dialog).getByText('You have a design review at 10 and lunch at noon.'),
    ).toBeTruthy()
    cleanup()

    setCurrentLanguage('ko')
    wrap(
      <VoiceCallRecapCard
        message={recapMessage()}
        team={{ team: 'Launch desk', leader: 'Chief of Staff' }}
      />,
    )
    expect(screen.getByText('Launch desk의 Chief of Staff 봇과의 통화')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '대화 내용 보기' }))
    const korean = screen.getByRole('dialog', { name: '음성 통화 대화 내용' })
    expect(within(korean).getByText('Chief of Staff')).toBeTruthy()
    expect(within(korean).queryByText('봇')).toBeNull()
  })

  it('labels the recap and transcript in Korean', () => {
    setCurrentLanguage('ko')
    wrap(<VoiceCallRecapCard message={recapMessage()} />)
    expect(screen.getByText('0:18 음성 통화 요약')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '대화 내용 보기' }))
    const dialog = screen.getByRole('dialog', { name: '음성 통화 대화 내용' })
    expect(within(dialog).getByText('나')).toBeTruthy()
    expect(within(dialog).getByText('봇')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    act(() => undefined)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
