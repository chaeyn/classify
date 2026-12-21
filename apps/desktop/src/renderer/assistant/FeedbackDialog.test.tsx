// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedbackApi, FeedbackDraft, FeedbackResult } from '../../shared/feedback'
import { FeedbackDialog } from './FeedbackDialog'
import { listToasts, resetToasts } from './toasts'
import { UiProvider } from './ui'

afterEach(() => {
  cleanup()
  resetToasts()
})

const draft: FeedbackDraft = {
  id: 'draft-1',
  versions: { app: '20261207.1.0', build: 'abc1234', platform: 'darwin-arm64', server: null },
  logs: [
    { name: 'main.log', text: '2026-12-10T09:59:00.000Z WARN  [app] reach <host> failed' },
    { name: 'daemon.log', text: 'daemon ready on test-box' },
  ],
  screenshot: 'data:image/png;base64,iVBORw0KGgo=',
}

function renderDialog(
  result: FeedbackResult | Error = {
    ok: true,
    folder: '/home/test-person/Downloads/Classify feedback 2026-12-10 09.30.05',
  },
  shown: FeedbackDraft = draft,
) {
  const send = vi.fn<FeedbackApi['send']>(async () => {
    if (result instanceof Error) throw result
    return result
  })
  const api: FeedbackApi = { prepare: vi.fn(), send }
  const onClose = vi.fn()
  render(
    <UiProvider container={document.body}>
      <FeedbackDialog draft={shown} api={api} onClose={onClose} />
    </UiProvider>,
  )
  return { send, onClose }
}

const describeText = (value: string) =>
  fireEvent.change(screen.getByLabelText('What happened'), { target: { value } })
const sendButton = () => screen.getByRole('button', { name: 'Send' })
const openPreview = () => fireEvent.click(screen.getByRole('button', { name: 'What will be sent' }))

describe('FeedbackDialog', () => {
  it('starts with both attachments on, the preview closed, and Send off', () => {
    renderDialog()
    expect(screen.getByRole('checkbox', { name: 'Attach recent logs' })).toHaveProperty(
      'checked',
      true,
    )
    expect(
      screen.getByRole('checkbox', { name: 'Attach a screenshot of this window' }),
    ).toHaveProperty('checked', true)
    expect(screen.queryByText('daemon ready on test-box')).toBeNull()
    expect(sendButton()).toHaveProperty('disabled', true)
  })

  it('keeps Send off for blank text', () => {
    renderDialog()
    describeText('   \n ')
    expect(sendButton()).toHaveProperty('disabled', true)
    describeText('The chat froze')
    expect(sendButton()).toHaveProperty('disabled', false)
  })

  it('turns the screenshot off when the window could not be captured', async () => {
    const { send } = renderDialog(undefined, { ...draft, screenshot: null })
    const box = screen.getByRole('checkbox', { name: 'Attach a screenshot of this window' })
    expect(box).toHaveProperty('checked', false)
    expect(box).toHaveProperty('disabled', true)
    describeText('The chat froze')
    fireEvent.click(sendButton())
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send.mock.calls[0]?.[0]).toMatchObject({ screenshot: false })
  })

  it('previews the versions, each log, and the screenshot', () => {
    renderDialog()
    openPreview()
    expect(screen.getByText(/App: 20261207\.1\.0 \(build abc1234\)/)).toBeTruthy()
    expect(screen.getByText(/Server: unknown/)).toBeTruthy()
    expect(screen.getByText('main.log')).toBeTruthy()
    expect(
      screen.getByText(/WARN {2}\[app\] reach <host> failed/, { normalizer: (text) => text }),
    ).toBeTruthy()
    expect(screen.getByText('daemon ready on test-box')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Screenshot of the Classify window' })).toHaveProperty(
      'src',
      draft.screenshot,
    )
  })

  it('removes the logs and the screenshot from the preview and from what is sent', async () => {
    const { send } = renderDialog()
    openPreview()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Attach recent logs' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Attach a screenshot of this window' }))
    expect(screen.queryByText('daemon ready on test-box')).toBeNull()
    expect(screen.queryByRole('img', { name: 'Screenshot of the Classify window' })).toBeNull()
    expect(screen.getByText(/App: 20261207\.1\.0/)).toBeTruthy()
    describeText('The chat froze')
    fireEvent.click(sendButton())
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send).toHaveBeenCalledWith({
      draft: 'draft-1',
      text: 'The chat froze',
      logs: false,
      screenshot: false,
    })
  })

  it('sends the chosen parts, closes, and names the saved folder', async () => {
    const { send, onClose } = renderDialog()
    describeText('The chat froze')
    fireEvent.click(sendButton())
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(send).toHaveBeenCalledWith({
      draft: 'draft-1',
      text: 'The chat froze',
      logs: true,
      screenshot: true,
    })
    expect(listToasts().map((toast) => toast.message)).toEqual([
      'Saved “Classify feedback 2026-12-10 09.30.05” in Downloads. Finish the issue in your browser.',
    ])
  })

  it('stays open and shows an error toast when saving fails', async () => {
    const { onClose } = renderDialog({ ok: false, error: 'disk full' })
    describeText('The chat froze')
    fireEvent.click(sendButton())
    await waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual([
        "Couldn't save the feedback: disk full",
      ]),
    )
    expect(listToasts()[0]?.tone).toBe('error')
    expect(onClose).not.toHaveBeenCalled()
    expect(sendButton()).toHaveProperty('disabled', false)
  })

  it('shows an error toast when the send call throws', async () => {
    const { onClose } = renderDialog(new Error('ipc closed'))
    describeText('The chat froze')
    fireEvent.click(sendButton())
    await waitFor(() =>
      expect(listToasts().map((toast) => toast.message)).toEqual([
        "Couldn't save the feedback: ipc closed",
      ]),
    )
    expect(onClose).not.toHaveBeenCalled()
  })
})
