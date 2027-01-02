// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../../shared/assistant'
import type { ThreadItem } from '../assistant/Thread'
import { setCallAudioActive } from './audioOwner'
import { useAutoReadAloud } from './autoReadAloud'
import type { ReadAloud } from './readAloud'
import { READ_ALOUD_IDLE } from './readAloudMachine'
import { readRepliesAloudStore } from './voicePrefs'

function bubble(id: string, overrides: Partial<Message> = {}): ThreadItem {
  return {
    kind: 'bubble',
    key: `msg:${id}`,
    message: {
      id,
      role: 'assistant',
      text: `Reply ${id}.`,
      timestamp: Date.parse('2026-12-07T10:00:00.000Z'),
      attachments: [],
      error: false,
      tool: null,
      ...overrides,
    },
    delivery: { state: 'delivered' },
  }
}

function fakeReader() {
  return {
    getState: () => READ_ALOUD_IDLE,
    subscribe: () => () => undefined,
    toggle: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    leave: vi.fn(),
  } satisfies ReadAloud
}

function Harness({
  items,
  reader,
  visible = true,
}: {
  items: readonly ThreadItem[]
  reader: ReadAloud | null
  visible?: boolean
}) {
  useAutoReadAloud(items, reader, visible)
  return null
}

afterEach(() => {
  cleanup()
  setCallAudioActive(false)
  window.localStorage.clear()
  readRepliesAloudStore.reset()
})

describe('auto read replies aloud', () => {
  it('never reads existing history or older prepended history, and reads only fresh bot replies', () => {
    readRepliesAloudStore.set(true)
    const reader = fakeReader()
    const initial = [bubble('old-1'), bubble('old-2')]
    const view = render(<Harness items={initial} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    view.rerender(<Harness items={[bubble('older-0'), ...initial]} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    const withNew = [bubble('older-0'), ...initial, bubble('new-1')]
    view.rerender(<Harness items={withNew} reader={reader} />)
    expect(reader.play).toHaveBeenCalledExactlyOnceWith('new-1', 'Reply new-1.')

    view.rerender(<Harness items={[...withNew]} reader={reader} />)
    expect(reader.play).toHaveBeenCalledTimes(1)

    view.rerender(<Harness items={[...withNew, bubble('new-2')]} reader={reader} />)
    expect(reader.play).toHaveBeenCalledTimes(2)
    expect(reader.play).toHaveBeenLastCalledWith('new-2', 'Reply new-2.')
  })

  it('ignores user messages, error replies, progress notes, and hidden threads', () => {
    readRepliesAloudStore.set(true)
    const reader = fakeReader()
    const base = [bubble('old-1')]
    const view = render(<Harness items={base} reader={reader} />)
    view.rerender(
      <Harness
        items={[
          ...base,
          bubble('u1', { role: 'user' }),
          bubble('e1', { error: true }),
          bubble('p1', { progressNote: true }),
          bubble('empty', { text: '   ' }),
        ]}
        reader={reader}
      />,
    )
    expect(reader.play).not.toHaveBeenCalled()

    view.rerender(<Harness items={[...base, bubble('hidden-1')]} reader={reader} visible={false} />)
    expect(reader.play).not.toHaveBeenCalled()
  })

  it('does not read while disabled, does not replay past messages when turned on, and stops when turned off', () => {
    readRepliesAloudStore.set(false)
    const reader = fakeReader()
    const first = [bubble('m1')]
    const view = render(<Harness items={first} reader={reader} />)
    const second = [...first, bubble('m2')]
    view.rerender(<Harness items={second} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    readRepliesAloudStore.set(true)
    view.rerender(<Harness items={second} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    const third = [...second, bubble('m3')]
    view.rerender(<Harness items={third} reader={reader} />)
    expect(reader.play).toHaveBeenCalledExactlyOnceWith('m3', 'Reply m3.')

    readRepliesAloudStore.set(false)
    view.rerender(<Harness items={third} reader={reader} />)
    expect(reader.stop).toHaveBeenCalledTimes(1)
  })

  it('does not speak new replies while a call owns audio', () => {
    readRepliesAloudStore.set(true)
    setCallAudioActive(true)
    const reader = fakeReader()
    const base = [bubble('old-1')]
    const view = render(<Harness items={base} reader={reader} />)
    const during = [...base, bubble('call-reply')]
    view.rerender(<Harness items={during} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    setCallAudioActive(false)
    view.rerender(<Harness items={[...during]} reader={reader} />)
    expect(reader.play).not.toHaveBeenCalled()

    view.rerender(<Harness items={[...during, bubble('after-call')]} reader={reader} />)
    expect(reader.play).toHaveBeenCalledExactlyOnceWith('after-call', 'Reply after-call.')
  })
})
