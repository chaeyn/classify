// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ATTACHMENT_MAX_BYTES,
  type Attachment,
  type ReplySuggestion,
  type VoiceEngineState,
} from '@chaeyn/classify-protocol'
import { setCurrentLanguage } from '../../shared/i18n'
import type { VoiceApi, VoiceDeviceApi } from '../../shared/voice'
import {
  PASTE_MAX_BYTES,
  type ServerMediaUpload,
  type UploadProgress,
  type UploadRequest,
} from '../../shared/media-upload'
import {
  Composer,
  type ComposerHandle,
  type ComposerIntent,
  type ComposerUploads,
} from './Composer'
import { composerAttachments } from './composerAttachments'
import { composerDrafts } from './composerDrafts'
import { ToastHost } from './ToastHost'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'
import {
  resetSendLatencyForTests,
  sendLatencyBuckets,
  takeComposerSend,
  type ComposerLatencyScope,
} from './sendLatency'
import { MicrophoneUnavailableError, type VoiceCapture } from '../voice/capture'
import type { VoiceInputDeps } from '../voice/voiceInput'
import { voiceLanguageStore } from '../voice/voiceLanguage'

afterEach(() => {
  cleanup()
  resetToasts()
  resetSendLatencyForTests()
  setCurrentLanguage('en')
  voiceLanguageStore.reset()
  window.localStorage.removeItem('classify.voiceLanguage')
  vi.restoreAllMocks()
  delete (window as { classify?: unknown }).classify
})

type Started = {
  request: UploadRequest
  progress(sent: number, total: number): void
  finish(result: ServerMediaUpload): void
}

function storedAs(name: string, size = 1): Attachment {
  return { media: 'c'.repeat(64), name, type: 'application/octet-stream', size }
}

function fakeUploads({ instant = true } = {}) {
  const started: Started[] = []
  const cancelUpload = vi.fn<ComposerUploads['cancelUpload']>()
  const uploads = {
    upload: (request: UploadRequest, onProgress: (progress: UploadProgress) => void) =>
      new Promise<ServerMediaUpload>((resolve) => {
        const name = request.source.kind === 'bytes' ? request.source.name : request.source.path
        started.push({
          request,
          progress: (sent, total) => onProgress({ upload: request.upload, sent, total }),
          finish: resolve,
        })
        if (instant) resolve({ ok: true, attachment: storedAs(name) })
      }),
    cancelUpload,
  } satisfies ComposerUploads
  return { uploads, started }
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function renderComposer({
  running = false,
  stopping = false,
  compact = false,
  instant = true,
  voice = null,
}: {
  running?: boolean
  stopping?: boolean
  compact?: boolean
  instant?: boolean
  voice?: VoiceInputDeps | null
} = {}) {
  const onSend = vi.fn()
  const onAbort = vi.fn()
  const handle = createRef<ComposerHandle>()
  const fake = fakeUploads({ instant })
  const view = render(
    <Composer
      ref={handle}
      placeholder="Message Research"
      compact={compact}
      running={running}
      stopping={stopping}
      disabled={false}
      uploads={fake.uploads}
      onSend={onSend}
      onAbort={onAbort}
      voice={voice}
    />,
    { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
  )
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
  return { onSend, onAbort, input, handle, ...fake, unmount: view.unmount }
}

function pick(...files: File[]) {
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files } })
}

function setComposerValue(input: HTMLTextAreaElement, value: string, cursor = value.length) {
  fireEvent.change(input, { target: { value } })
  input.setSelectionRange(cursor, cursor)
}

function fileOfSize(name: string, size: number): File {
  const file = new File(['x'], name, { type: 'application/pdf' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

describe('Composer', () => {
  it('sends on Enter, keeps Shift+Enter for a new line on plain text, and clears the draft', () => {
    const { onSend, input } = renderComposer()
    fireEvent.change(input, { target: { value: 'Summarize this' } })

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('Summarize this')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Summarize this', [])
    expect(input.value).toBe('')
  })

  it('continues numbered and bulleted lists on Shift+Enter without sending', () => {
    const { onSend, input } = renderComposer()
    setComposerValue(input, '1. text')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('1. text\n2. ')

    setComposerValue(input, '- item')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(input.value).toBe('- item\n- ')
  })

  it('exits a list on Shift+Enter when the item is empty', () => {
    const { onSend, input } = renderComposer()
    setComposerValue(input, '1. foo\n2. ')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('1. foo\n')
  })

  it('ignores Shift+Enter list handling while IME is composing', () => {
    const { input } = renderComposer()
    setComposerValue(input, '1. 한글')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true, isComposing: true })
    expect(input.value).toBe('1. 한글')
  })

  it('applies list continue through insertText so undo stays one step', () => {
    const exec = vi.fn((command: string, _ui?: boolean, value?: string) => {
      if (command !== 'insertText') return false
      const el = document.activeElement as HTMLTextAreaElement
      const start = el.selectionStart
      const end = el.selectionEnd
      const text = typeof value === 'string' ? value : ''
      el.value = el.value.slice(0, start) + text + el.value.slice(end)
      el.setSelectionRange(start + text.length, start + text.length)
      el.dispatchEvent(
        new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }),
      )
      return true
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: exec,
    })

    const { input } = renderComposer()
    setComposerValue(input, '1. text')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })

    expect(exec).toHaveBeenCalledWith('insertText', false, '\n2. ')
    expect(input.value).toBe('1. text\n2. ')
  })

  it('does not send an empty message', () => {
    const { onSend, input } = renderComposer()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('fills the draft from a handle, keeping what the user already typed', () => {
    const { onSend, input, handle } = renderComposer()
    setComposerValue(input, 'why is this broken?')

    act(() => handle.current?.setText('The page "Page" reported 1 error.\n1. boom'))

    expect(input.value).toBe('why is this broken?\n\nThe page "Page" reported 1 error.\n1. boom')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps what was typed after the handle was taken', () => {
    const { onSend, input, handle } = renderComposer()
    const taken = handle.current
    setComposerValue(input, 'typed later')

    act(() => taken?.setText('The page "Page" reported 1 error.'))

    expect(input.value).toBe('typed later\n\nThe page "Page" reported 1 error.')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('fills an empty draft with the report alone and focuses the textarea', () => {
    const { onSend, input, handle } = renderComposer()
    setComposerValue(input, '   ')

    act(() => handle.current?.setText('The page "Page" reported 1 error.'))

    expect(input.value).toBe('The page "Page" reported 1 error.')
    expect(document.activeElement).toBe(input)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('refuses pasted files over the 20 MB paste limit before uploading and keeps the rest', async () => {
    const { onSend, started } = renderComposer()
    const tooLarge = fileOfSize('scan.pdf', PASTE_MAX_BYTES + 1)
    const atLimit = fileOfSize('notes.pdf', PASTE_MAX_BYTES)

    pick(tooLarge, atLimit)
    await settle()

    expect(screen.getByRole('alert').textContent).toBe('scan.pdf is over the 20 MB limit.')
    const chips = within(screen.getByRole('list', { name: 'Files to send' }))
    expect(chips.queryByText('scan.pdf')).toBeNull()
    expect(chips.getByText('notes.pdf')).toBeTruthy()
    expect(started.map((entry) => entry.request.source.kind)).toEqual(['bytes'])

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('', [
      { file: atLimit, attachment: storedAs('notes.pdf') },
    ])
  })

  it('uploads a file on disk by its path up to 1 GB and refuses one over it', async () => {
    const paths = new Map<File, string>()
    ;(window as { classify?: unknown }).classify = {
      localFiles: { pathForFile: (file: File) => paths.get(file) ?? null },
    }
    const { started } = renderComposer()
    const video = fileOfSize('walkthrough.mov', ATTACHMENT_MAX_BYTES)
    const backup = fileOfSize('backup.tar', ATTACHMENT_MAX_BYTES + 1)
    paths.set(video, '/srv/walkthrough.mov')
    paths.set(backup, '/srv/backup.tar')

    pick(video, backup)
    await settle()

    expect(screen.getByRole('alert').textContent).toBe('backup.tar is over the 1 GB limit.')
    expect(started.map((entry) => entry.request.source)).toEqual([
      { kind: 'path', path: '/srv/walkthrough.mov', mimeType: 'application/pdf' },
    ])
  })

  it('moves focus to the end of the draft after a file is attached by picker, paste, or drop', async () => {
    const { input, handle } = renderComposer()
    const focus = vi.spyOn(input, 'focus')
    const attachAndExpectFocus = (attach: () => void) => {
      setComposerValue(input, 'See the attached', 0)
      input.blur()
      attach()
      expect(document.activeElement).toBe(input)
      expect(input.selectionStart).toBe('See the attached'.length)
      expect(input.selectionEnd).toBe('See the attached'.length)
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true })
    }

    attachAndExpectFocus(() =>
      fireEvent.change(screen.getByTestId('composer-file-input'), {
        target: { files: [fileOfSize('picked.pdf', 10)] },
      }),
    )
    attachAndExpectFocus(() =>
      fireEvent.paste(input, { clipboardData: { files: [fileOfSize('pasted.pdf', 10)] } }),
    )
    attachAndExpectFocus(() => act(() => handle.current?.addFiles([fileOfSize('dropped.pdf', 10)])))

    await settle()
    const chips = within(screen.getByRole('list', { name: 'Files to send' }))
    expect(chips.getByText('picked.pdf')).toBeTruthy()
    expect(chips.getByText('pasted.pdf')).toBeTruthy()
    expect(chips.getByText('dropped.pdf')).toBeTruthy()
  })

  it('shows a removable thumbnail for pending image files under 20 MB', async () => {
    renderComposer()
    const photo = new File([new Uint8Array([1, 2, 3, 4])], 'photo.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('composer-file-input'), {
      target: { files: [photo] },
    })
    await settle()
    const list = screen.getByRole('list', { name: 'Files to send' })
    expect(within(list).getByRole('button', { name: 'Open photo.png' })).toBeTruthy()
    expect(within(list).getByRole('img', { name: 'photo.png' })).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: 'Remove photo.png' }))
    expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull()
  })

  it('shows a thumbnail for screenshot files even when the mime type is empty', () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:screenshot')
    renderComposer()
    const shot = new File([new Uint8Array([1, 2, 3, 4])], 'Screenshot desk.png', { type: '' })
    Object.defineProperty(shot, 'size', { value: 1_300_000 })
    fireEvent.change(screen.getByTestId('composer-file-input'), {
      target: { files: [shot] },
    })
    const list = screen.getByRole('list', { name: 'Files to send' })
    expect(within(list).getByRole('img', { name: 'Screenshot desk.png' })).toBeTruthy()
    expect(within(list).queryByRole('button', { name: 'Open Screenshot desk.png' })).toBeTruthy()
    expect(create).toHaveBeenCalledOnce()
    create.mockRestore()
  })

  it('revokes the object URL when a pending image is removed', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pending-photo')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    renderComposer()
    const photo = new File([new Uint8Array([1, 2, 3, 4])], 'photo.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('composer-file-input'), {
      target: { files: [photo] },
    })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo.png' }))
    expect(revoke).toHaveBeenCalledWith('blob:pending-photo')
    create.mockRestore()
    revoke.mockRestore()
  })

  it('revokes the object URL when a pending image is sent', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sent-photo')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const { onSend } = renderComposer()
    const photo = new File([new Uint8Array([1, 2, 3, 4])], 'photo.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('composer-file-input'), {
      target: { files: [photo] },
    })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('', [
      { file: photo, attachment: storedAs('photo.png') },
    ])
    expect(revoke).toHaveBeenCalledWith('blob:sent-photo')
    expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull()
    create.mockRestore()
    revoke.mockRestore()
  })

  it('shows only Stop until a running chat has a follow-up to queue', () => {
    const { onAbort, onSend, input } = renderComposer({ running: true })
    expect(screen.queryByRole('button', { name: 'Queue message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Stop (Esc)' }))
    expect(onAbort).toHaveBeenCalledOnce()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'Follow up' } })
    expect(screen.getByRole('button', { name: 'Queue message' })).toHaveProperty('disabled', false)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Follow up', [])
    expect(screen.queryByRole('button', { name: 'Queue message' })).toBeNull()
  })

  it('shows Queue for attachments without text during a running chat', async () => {
    const { onSend } = renderComposer({ running: true })
    const file = new File(['Follow up'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [file] } })
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('', [
      { file, attachment: storedAs('notes.txt') },
    ])
    expect(screen.queryByRole('button', { name: 'Queue message' })).toBeNull()
  })

  it('shows a compact reply strip, clears it with Esc, and keeps focus in the textarea', () => {
    const onCancelIntent = vi.fn()
    const onSend = vi.fn()
    const onAbort = vi.fn()
    render(
      <Composer
        placeholder="Message Research"
        running={false}
        disabled={false}
        onSend={onSend}
        onAbort={onAbort}
        intent={{
          kind: 'reply',
          id: 'm2',
          sender: 'Chief',
          quote: 'Here is the plan for the week.',
        }}
        onCancelIntent={onCancelIntent}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    const strip = screen.getByRole('status', { name: 'Replying to Chief' })
    expect(within(strip).getByText('Replying to Chief')).toBeTruthy()
    expect(within(strip).getByText('Here is the plan for the week.')).toBeTruthy()
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onCancelIntent).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(input)
  })

  it('clears the reply strip with × and keeps focus in the textarea', () => {
    const onCancelIntent = vi.fn()
    render(
      <Composer
        placeholder="Message Research"
        running={false}
        disabled={false}
        onSend={vi.fn()}
        onAbort={vi.fn()}
        intent={{
          kind: 'reply',
          id: 'm2',
          sender: 'Chief',
          quote: 'Here is the plan for the week.',
        }}
        onCancelIntent={onCancelIntent}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reply (Esc)' }))
    expect(onCancelIntent).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(input)
  })

  it('opens the file picker from + with no New topic menu or Cmd+Shift+N', () => {
    render(
      <Composer
        placeholder="Message Research"
        running={false}
        disabled={false}
        uploads={fakeUploads().uploads}
        onSend={vi.fn()}
        onAbort={vi.fn()}
      />,
      { wrapper: ({ children }) => <UiProvider container={document.body}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    expect(fireEvent.keyDown(input, { key: 'N', metaKey: true, shiftKey: true })).toBe(true)
    expect(screen.queryByRole('button', { name: 'Attach or new topic' })).toBeNull()
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')
    const click = vi.spyOn(picker as HTMLInputElement, 'click').mockImplementation(() => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))
    expect(click).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menuitem')).toBeNull()
  })
})

describe('Composer uploads', () => {
  it('shows progress while a file uploads and keeps Send off until it is done', async () => {
    const { onSend, input, started } = renderComposer({ instant: false })
    fireEvent.change(input, { target: { value: 'Here is the clip' } })
    pick(new File(['x'], 'clip.mov', { type: 'video/quicktime' }))
    await settle()

    act(() => started[0]?.progress(42, 100))
    const bar = screen.getByRole('progressbar', { name: 'Uploading clip.mov' })
    expect(bar.getAttribute('aria-valuenow')).toBe('42')
    expect(screen.getByText('42%')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe(
      'Send is available when the uploads finish.',
    )
    const waiting = screen.getByRole('button', { name: 'Waiting for uploads' })
    expect(waiting).toHaveProperty('disabled', true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()

    await act(async () => started[0]?.finish({ ok: true, attachment: storedAs('clip.mov', 100) }))
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('Here is the clip', [
      { file: expect.any(File), attachment: storedAs('clip.mov', 100) },
    ])
  })

  it('cancels a running upload from its chip and drops the file', async () => {
    const { started, uploads, input } = renderComposer({ instant: false })
    fireEvent.change(input, { target: { value: 'hi' } })
    pick(new File(['x'], 'wrong.zip'))
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel upload of wrong.zip' }))

    expect(uploads.cancelUpload).toHaveBeenCalledExactlyOnceWith(started[0]?.request.upload)
    expect(screen.queryByRole('list', { name: 'Files to send' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false)
  })

  it('shows a failed upload with its error and sends only after the file is removed', async () => {
    const { started, input, onSend } = renderComposer({ instant: false })
    fireEvent.change(input, { target: { value: 'hi' } })
    pick(new File(['x'], 'big.iso'))
    await settle()

    await act(async () =>
      started[0]?.finish({ ok: false, error: 'big.iso was not uploaded: the disk is full' }),
    )

    expect(
      [...screen.getByRole('alert').querySelectorAll('.composer-error-line')].map(
        (line) => line.textContent,
      ),
    ).toEqual([
      'big.iso was not uploaded: the disk is full',
      'Remove the files that failed to upload to send.',
    ])
    const chips = within(screen.getByRole('list', { name: 'Files to send' }))
    expect(chips.getByText('Failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)

    fireEvent.click(chips.getByRole('button', { name: 'Remove big.iso' }))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledExactlyOnceWith('hi', [])
  })

  it('cancels uploads that are still running when the composer goes away', async () => {
    const { started, uploads, unmount } = renderComposer({ instant: false })
    pick(new File(['x'], 'a.mov'), new File(['y'], 'b.mov'))
    await settle()
    await act(async () => started[1]?.finish({ ok: true, attachment: storedAs('b.mov') }))

    unmount()

    expect(uploads.cancelUpload.mock.calls).toEqual([[started[0]?.request.upload]])
  })

  it('has no attach button where files cannot be sent', () => {
    render(
      <Composer
        placeholder="Steer"
        running={false}
        disabled={false}
        onSend={vi.fn()}
        onAbort={vi.fn()}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
  })
})

describe('Composer drafts', () => {
  afterEach(() => {
    composerDrafts.reset()
    composerAttachments.reset()
    localStorage.clear()
  })

  function renderKeyed(draftKey: string, intent: ComposerIntent | null = null) {
    const onSend = vi.fn()
    const props = {
      placeholder: 'Message Research',
      running: false,
      disabled: false,
      onSend,
      onAbort: () => undefined,
    }
    const view = render(<Composer {...props} draftKey={draftKey} intent={intent} />, {
      wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
    })
    const input = () =>
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    const rerender = (key: string, nextIntent: ComposerIntent | null = null) =>
      view.rerender(<Composer {...props} draftKey={key} intent={nextIntent} />)
    return { input, rerender, onSend, unmount: view.unmount }
  }

  it('keeps unsent text per conversation across a remount and a bot switch', () => {
    const first = renderKeyed('chat:agent:research:main')
    fireEvent.change(first.input(), { target: { value: 'for research' } })
    first.rerender('chat:agent:writer:main')
    expect(first.input().value).toBe('')
    fireEvent.change(first.input(), { target: { value: 'for writer' } })
    first.rerender('chat:agent:research:main')
    expect(first.input().value).toBe('for research')
    first.unmount()

    const again = renderKeyed('chat:agent:writer:main')
    expect(again.input().value).toBe('for writer')
  })

  it('keeps attachments with their conversation and never moves them to another chat', async () => {
    const fake = fakeUploads()
    const onSend = vi.fn()
    const props = {
      placeholder: 'Message Research',
      running: false,
      disabled: false,
      uploads: fake.uploads,
      onSend,
      onAbort: () => undefined,
    }
    const view = render(<Composer {...props} draftKey="chat:a" />, {
      wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
    })
    pick(new File(['x'], 'notes.pdf', { type: 'application/pdf' }))
    await settle()
    expect(screen.getByText('notes.pdf')).toBeTruthy()

    view.rerender(<Composer {...props} draftKey="chat:b" />)
    expect(screen.queryByText('notes.pdf')).toBeNull()

    view.rerender(<Composer {...props} draftKey="chat:a" />)
    await settle()
    expect(screen.getByText('notes.pdf')).toBeTruthy()

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Research' }), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledOnce()
    view.rerender(<Composer {...props} draftKey="chat:b" />)
    view.rerender(<Composer {...props} draftKey="chat:a" />)
    expect(screen.queryByText('notes.pdf')).toBeNull()
  })

  it('restarts an upload that was running when the chat was left', async () => {
    const fake = fakeUploads({ instant: false })
    const props = {
      placeholder: 'Message Research',
      running: false,
      disabled: false,
      uploads: fake.uploads,
      onSend: vi.fn(),
      onAbort: () => undefined,
    }
    const view = render(<Composer {...props} draftKey="chat:a" />, {
      wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
    })
    pick(new File(['x'], 'clip.mov', { type: 'video/quicktime' }))
    await settle()
    view.rerender(<Composer {...props} draftKey="chat:b" />)
    expect(fake.uploads.cancelUpload).toHaveBeenCalledExactlyOnceWith(
      fake.started[0]?.request.upload,
    )

    view.rerender(<Composer {...props} draftKey="chat:a" />)
    await settle()
    expect(fake.started).toHaveLength(2)
    await act(async () => fake.started[1]?.finish({ ok: true, attachment: storedAs('clip.mov') }))
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  })

  it('clears the stored draft on send', () => {
    const view = renderKeyed('chat:a')
    fireEvent.change(view.input(), { target: { value: 'hello' } })
    fireEvent.keyDown(view.input(), { key: 'Enter' })
    expect(view.onSend).toHaveBeenCalledWith('hello', [])
    expect(composerDrafts.get('chat:a')).toBe('')
  })

  it('editing a sent message does not overwrite the draft, and cancel brings it back', () => {
    const view = renderKeyed('chat:a')
    fireEvent.change(view.input(), { target: { value: 'my draft' } })
    view.rerender('chat:a', { kind: 'edit', id: 'm1', text: 'old message' })
    expect(view.input().value).toBe('old message')
    fireEvent.change(view.input(), { target: { value: 'old message, fixed' } })
    expect(composerDrafts.get('chat:a')).toBe('my draft')
    fireEvent.keyDown(view.input(), { key: 'Escape' })
    expect(view.input().value).toBe('my draft')
  })
})

describe('Composer Esc stops running turn', () => {
  it('stops a running turn on Esc when the composer is empty', () => {
    const { onAbort, onSend, input } = renderComposer({ running: true })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('stops a running turn on Esc when the composer has text, keeping the draft unsent', () => {
    const { onAbort, onSend, input } = renderComposer({ running: true })
    fireEvent.change(input, { target: { value: 'Next question for the bot' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('Next question for the bot')
  })

  it('never stops a running turn during Korean IME composition (isComposing or keyCode 229)', () => {
    const { onAbort, input } = renderComposer({ running: true })
    fireEvent.change(input, { target: { value: '한글' } })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(onAbort).not.toHaveBeenCalled()
    expect(input.value).toBe('한글')
  })

  it('does not double-stop while stopping is true or on key repeat', () => {
    const first = renderComposer({ running: true, stopping: true })
    fireEvent.keyDown(first.input, { key: 'Escape' })
    expect(first.onAbort).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stopping…' }).disabled).toBe(true)
    first.unmount()

    const second = renderComposer({ running: true, stopping: false })
    fireEvent.keyDown(second.input, { key: 'Escape', repeat: true })
    expect(second.onAbort).not.toHaveBeenCalled()
  })

  it('dismisses the mention picker before stopping a running turn', () => {
    const onAbort = vi.fn()
    render(
      <Composer
        placeholder="Message Team"
        running
        disabled={false}
        onSend={vi.fn()}
        onAbort={onAbort}
        mentionMembers={[{ id: 'alpha', name: 'Alpha', displayName: 'Alpha' }]}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Team' })
    fireEvent.change(input, { target: { value: '@Al' } })
    input.setSelectionRange(3, 3)
    fireEvent.select(input)
    expect(screen.getByRole('listbox')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onAbort).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
    expect(input.value).toBe('@Al')
  })

  it('cancels a reply or edit intent before stopping a running turn', () => {
    const onAbort = vi.fn()
    const onCancelIntent = vi.fn()
    const view = render(
      <Composer
        placeholder="Message Research"
        running
        disabled={false}
        onSend={vi.fn()}
        onAbort={onAbort}
        intent={{ kind: 'reply', id: 'm1', sender: 'Chief', quote: 'Check this.' }}
        onCancelIntent={onCancelIntent}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onCancelIntent).toHaveBeenCalledOnce()
    expect(onAbort).not.toHaveBeenCalled()

    view.rerender(
      <Composer
        placeholder="Message Research"
        running
        disabled={false}
        onSend={vi.fn()}
        onAbort={onAbort}
        intent={null}
        onCancelIntent={onCancelIntent}
      />,
    )
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
  })

  it('yields Esc when a dialog, menu, or quick-chat pane is open', () => {
    const { onAbort, input } = renderComposer({ running: true })

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).not.toHaveBeenCalled()
    dialog.remove()

    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.appendChild(menu)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).not.toHaveBeenCalled()
    menu.remove()

    const quick = document.createElement('aside')
    quick.id = 'quick-chat-pane'
    document.body.appendChild(quick)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).not.toHaveBeenCalled()
    quick.remove()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
  })

  it('keeps Stop without Esc behavior on compact composers', () => {
    const { onAbort, input } = renderComposer({ running: true, compact: true })
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).not.toHaveBeenCalled()
  })

  it('localizes the chat stop tooltip in Korean', () => {
    setCurrentLanguage('ko')
    renderComposer({ running: true })
    expect(screen.getByRole('button', { name: '중지 (Esc)' })).toBeTruthy()
  })
})

const NANO: VoiceEngineState = {
  engine: 'cohere-nano',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

function fakeVoice({ transcript = 'big' } = {}) {
  let onAudio: (chunk: Uint8Array) => void = () => undefined
  let partial: ((partial: { session: string; text: string; engine: string }) => void) | null = null
  const api = {
    status: vi.fn<VoiceApi['status']>(async () => ({ ok: true, value: { stt: [NANO] } })),
    microphone: vi.fn<VoiceApi['microphone']>(async () => true),
    open: vi.fn<VoiceApi['open']>(async () => ({ ok: true, value: { session: 'stt-1' } })),
    push: vi.fn<VoiceApi['push']>(async () => ({ ok: true, value: null })),
    close: vi.fn<VoiceApi['close']>(async () => ({
      ok: true,
      value: { text: ` ${transcript} `, engine: 'cohere-nano' },
    })),
    cancel: vi.fn<VoiceApi['cancel']>(async () => ({ ok: true, value: null })),
    onPartial(listener: (partial: { session: string; text: string; engine: string }) => void) {
      partial = listener
      return () => {
        partial = null
      }
    },
  }
  const stop = vi.fn(async () => undefined)
  const capture = {
    start: vi.fn<VoiceCapture['start']>(async (listener) => {
      onAudio = listener
      return { stop }
    }),
  }
  return {
    deps: { api, capture } satisfies VoiceInputDeps,
    api,
    capture,
    stop,
    speak: (...bytes: number[]) => onAudio(Uint8Array.from(bytes)),
    emitPartial: (text: string) => partial?.({ session: 'stt-1', text, engine: 'cohere-nano' }),
  }
}

function fakeDeviceVoice({ transcript = 'device final' } = {}) {
  const voice = fakeVoice()
  let partial: ((partial: { session: string; text: string }) => void) | null = null
  const device: VoiceDeviceApi = {
    available: vi.fn(async () => true),
    locales: vi.fn(async () => []),
    open: vi.fn(async () => ({ ok: true as const, value: { session: 'speech-1' } })),
    push: vi.fn(async () => ({ ok: true as const, value: null })),
    close: vi.fn(async () => ({ ok: true as const, value: { text: transcript } })),
    cancel: vi.fn(async () => ({ ok: true as const, value: null })),
    onPartial(listener) {
      partial = listener
      return () => {
        partial = null
      }
    },
  }
  return {
    ...voice,
    deps: { ...voice.deps, device, locale: () => 'ko-KR' } satisfies VoiceInputDeps,
    device,
    emitPartial: (text: string) => partial?.({ session: 'speech-1', text }),
  }
}

describe('Composer voice input', () => {
  const voiceButton = (name: string) => screen.getByRole('button', { name })
  const titlebar = () => render(<ToastHost placement="titlebar" />).container

  it('has no microphone in a compact composer or without a voice bridge', () => {
    renderComposer({ compact: true, voice: fakeVoice().deps })
    expect(screen.queryByRole('button', { name: 'Voice input' })).toBeNull()
    cleanup()
    renderComposer()
    expect(screen.queryByRole('button', { name: 'Voice input' })).toBeNull()
  })

  it('records on click, streams audio, and puts the transcript at the caret without sending', async () => {
    const voice = fakeVoice()
    const { input, onSend } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hello world', 5)

    fireEvent.click(voiceButton('Voice input'))
    await settle()
    expect(voiceButton('Stop recording')).toBeTruthy()
    expect(screen.getByRole('timer').textContent).toBe('0:00')

    voice.speak(1, 2, 3, 4)
    await settle()
    expect(voice.api.push).toHaveBeenCalledExactlyOnceWith('stt-1', Uint8Array.of(1, 2, 3, 4))

    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(voice.stop).toHaveBeenCalledOnce()
    expect(voice.api.close).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(input.value).toBe('Hello big world')
    expect(input.selectionStart).toBe('Hello big'.length)
    expect(document.activeElement).toBe(input)
    expect(onSend).not.toHaveBeenCalled()
    expect(voiceButton('Voice input')).toBeTruthy()
  })

  it('shows live partial text in the composer input while recording', async () => {
    const voice = fakeVoice()
    const { input } = renderComposer({ voice: voice.deps })
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    voice.emitPartial('안녕')
    await settle()
    expect(input.value).toBe('안녕')
    expect(input.selectionStart).toBe(2)
    expect(document.querySelector('.composer-voice-partial')).toBeNull()
    expect(voiceButton('Stop recording')).toBeTruthy()
  })

  it('replaces the interim text on each partial and with the final transcript without duplication', async () => {
    const voice = fakeVoice({ transcript: 'bigger' })
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hello world', 5)
    fireEvent.click(voiceButton('Voice input'))
    await settle()

    voice.emitPartial('big')
    await settle()
    expect(input.value).toBe('Hello big world')
    expect(input.selectionStart).toBe('Hello big'.length)

    voice.emitPartial('bigger than')
    await settle()
    expect(input.value).toBe('Hello bigger than world')
    expect(input.selectionStart).toBe('Hello bigger than'.length)

    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(input.value).toBe('Hello bigger world')
    expect(input.selectionStart).toBe('Hello bigger'.length)
    expect(input.selectionStart).toBe(input.selectionEnd)
  })

  it('removes the interim text on cancel and keeps the draft and cursor', async () => {
    const voice = fakeVoice()
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hello world', 5)
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    voice.emitPartial('big')
    await settle()
    expect(input.value).toBe('Hello big world')

    fireEvent.keyDown(input, { key: 'Escape' })
    await settle()
    expect(input.value).toBe('Hello world')
    expect(input.selectionStart).toBe(5)
    expect(input.selectionEnd).toBe(5)
    expect(voiceButton('Voice input')).toBeTruthy()
  })

  it('keeps text typed before the interim while updating the transcript range', async () => {
    const voice = fakeVoice({ transcript: 'bigger' })
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hello', 5)
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    voice.emitPartial('big')
    await settle()

    fireEvent.change(input, { target: { value: 'X Hello big' } })
    input.setSelectionRange(1, 1)
    voice.emitPartial('bigger')
    await settle()
    expect(input.value).toBe('X Hello bigger')
    expect(input.selectionStart).toBe(1)

    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(input.value).toBe('X Hello bigger')
  })

  it('keeps text typed after the interim and removes only the interim on cancel', async () => {
    const voice = fakeVoice()
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hello', 5)
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    voice.emitPartial('big')
    await settle()
    fireEvent.change(input, { target: { value: 'Hello big!' } })
    input.setSelectionRange(10, 10)

    fireEvent.keyDown(input, { key: 'Escape' })
    await settle()
    expect(input.value).toBe('Hello!')
    expect(input.selectionStart).toBe(5)
  })

  it('streams live partials from the on-device engine into the input', async () => {
    const voice = fakeDeviceVoice({ transcript: 'device final' })
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Hi', 3)
    fireEvent.click(voiceButton('Voice input'))
    await settle()

    voice.emitPartial('there')
    await settle()
    expect(input.value).toBe('Hi there')

    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(input.value).toBe('Hi device final')
    expect(voice.api.open).not.toHaveBeenCalled()
    expect(voice.api.close).not.toHaveBeenCalled()
  })

  it('explains an unsupported on-device language and falls back to the server', async () => {
    const voice = fakeVoice({ transcript: 'server' })
    const device: VoiceDeviceApi = {
      available: vi.fn(async () => true),
      locales: vi.fn(async () => []),
      open: vi.fn(async () => ({
        ok: false as const,
        code: 'unavailable' as const,
        reason: 'locale' as const,
        error: 'unsupported locale',
      })),
      push: vi.fn(async () => ({ ok: true as const, value: null })),
      close: vi.fn(async () => ({ ok: true as const, value: { text: '' } })),
      cancel: vi.fn(async () => ({ ok: true as const, value: null })),
    }
    const { input } = renderComposer({
      voice: { ...voice.deps, device, locale: () => 'ko-KR' },
    })
    const host = titlebar()
    setComposerValue(input, 'Hi', 3)
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    expect(within(host).getByRole('status').textContent).toContain(
      'On-device speech does not support Korean. Using Classify Server instead.',
    )
    expect(voice.api.open).toHaveBeenCalledOnce()
    voice.emitPartial('server')
    await settle()
    expect(input.value).toBe('Hi server')
  })

  it('does not show the voice input language next to the microphone', () => {
    voiceLanguageStore.set('ko-KR')
    renderComposer({ voice: fakeVoice().deps })
    expect(screen.queryByTitle(/Voice input language/)).toBeNull()
    expect(screen.queryByText('한국어')).toBeNull()
  })

  it('adds a space before and after the transcript only where words would touch', async () => {
    const voice = fakeVoice({ transcript: 'today' })
    const { input } = renderComposer({ voice: voice.deps })
    setComposerValue(input, 'Ship it.Thanks', 8)
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(input.value).toBe('Ship it. today Thanks')
  })

  it('stops on release after a hold of 500 ms or longer, and keeps recording after a shorter press', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const voice = fakeVoice()
      const { input } = renderComposer({ voice: voice.deps })
      vi.setSystemTime(10_000)
      fireEvent.pointerDown(voiceButton('Voice input'), { button: 0 })
      await settle()
      vi.setSystemTime(10_200)
      fireEvent.pointerUp(voiceButton('Stop recording'))
      await settle()
      expect(voice.api.close).not.toHaveBeenCalled()
      fireEvent.pointerDown(voiceButton('Stop recording'), { button: 0 })
      await settle()
      expect(voice.api.close).toHaveBeenCalledOnce()
      expect(input.value).toBe('big')

      vi.setSystemTime(20_000)
      fireEvent.pointerDown(voiceButton('Voice input'), { button: 0 })
      await settle()
      vi.setSystemTime(20_500)
      fireEvent.pointerUp(document.body)
      await settle()
      expect(voice.api.close).toHaveBeenCalledTimes(2)
      expect(input.value).toBe('big big')
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels on Esc while recording before it stops a running turn', async () => {
    const voice = fakeVoice()
    const { input, onAbort } = renderComposer({ running: true, voice: voice.deps })
    setComposerValue(input, 'Keep this draft')
    fireEvent.click(voiceButton('Voice input'))
    await settle()

    fireEvent.keyDown(input, { key: 'Escape' })
    await settle()
    expect(onAbort).not.toHaveBeenCalled()
    expect(voice.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(voice.stop).toHaveBeenCalledOnce()
    expect(voice.api.close).not.toHaveBeenCalled()
    expect(input.value).toBe('Keep this draft')
    expect(voiceButton('Voice input')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onAbort).toHaveBeenCalledOnce()
  })

  it('cancels on Esc while transcribing', async () => {
    const voice = fakeVoice()
    let answer: (text: string) => void = () => undefined
    voice.api.close.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = (text) => resolve({ ok: true, value: { text, engine: 'cohere-nano' } })
        }),
    )
    const { input } = renderComposer({ voice: voice.deps })
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    fireEvent.keyDown(input, { key: 'Escape' })
    await settle()
    expect(voice.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(voiceButton('Voice input')).toBeTruthy()
    answer('done')
    await settle()
    expect(input.value).toBe('')
  })

  it('cancels on Esc while starting and never opens the microphone', async () => {
    const voice = fakeVoice()
    let allow: (value: boolean) => void = () => undefined
    voice.api.microphone.mockImplementation(() => new Promise((resolve) => (allow = resolve)))
    const { input } = renderComposer({ voice: voice.deps })
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    expect(voiceButton('Starting voice input…').getAttribute('aria-disabled')).toBe('true')

    fireEvent.keyDown(input, { key: 'Escape' })
    allow(true)
    await settle()
    expect(voice.api.open).not.toHaveBeenCalled()
    expect(voice.capture.start).not.toHaveBeenCalled()
    expect(voiceButton('Voice input')).toBeTruthy()
  })

  it('cancels the recording when the conversation changes or the composer goes away', async () => {
    const voice = fakeVoice()
    const { unmount } = renderComposer({ voice: voice.deps })
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    unmount()
    await settle()
    expect(voice.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(voice.stop).toHaveBeenCalledOnce()
  })

  it('shows a working indicator and cancels on click while transcribing', async () => {
    const voice = fakeVoice()
    let answer: (text: string) => void = () => undefined
    voice.api.close.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = (text) => resolve({ ok: true, value: { text, engine: 'cohere-nano' } })
        }),
    )
    const { input } = renderComposer({ voice: voice.deps })
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(screen.getByRole('status', { name: 'Transcribing…' })).toBeTruthy()
    fireEvent.click(voiceButton('Cancel voice input'))
    await settle()
    expect(voice.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(voice.api.open).toHaveBeenCalledOnce()
    expect(voiceButton('Voice input')).toBeTruthy()
    answer('done')
    await settle()
    expect(input.value).toBe('')
  })

  it.each([
    {
      name: 'a server that predates voice input',
      setup: (voice: ReturnType<typeof fakeVoice>) =>
        voice.api.status.mockResolvedValue({
          ok: false,
          code: 'outdated',
          error: 'This needs a newer Classify Server. Update Classify Server.',
          missing: { side: 'server', feature: 'voice.status' },
        }),
      text: 'This needs a newer Classify Server. Update Classify Server.',
    },
    {
      name: 'no built-in engine installed',
      setup: (voice: ReturnType<typeof fakeVoice>) =>
        voice.api.status.mockResolvedValue({
          ok: true,
          value: { stt: [{ ...NANO, ready: false, reason: 'not_installed' }] },
        }),
      text: 'Voice input needs the built-in voice engine. Install it with `classify settings set --voice-install`, or use the setup guide.',
    },
    {
      name: 'an older server without whisper-cli',
      setup: (voice: ReturnType<typeof fakeVoice>) =>
        voice.api.status.mockResolvedValue({
          ok: true,
          value: {
            stt: [{ ...NANO, engine: 'whisper-cpp', ready: false, reason: 'not_installed' }],
          },
        }),
      text: 'Voice input needs whisper-cpp on Classify Server. The setup guide has the steps.',
    },
    {
      name: 'no model',
      setup: (voice: ReturnType<typeof fakeVoice>) =>
        voice.api.status.mockResolvedValue({
          ok: true,
          value: { stt: [{ ...NANO, ready: false, reason: 'no_model' }] },
        }),
      text: 'Voice input needs a Cohere Transcribe Nano model on Classify Server. The setup guide has the steps.',
    },
    {
      name: 'a refused microphone',
      setup: (voice: ReturnType<typeof fakeVoice>) => voice.api.microphone.mockResolvedValue(false),
      text: 'Classify cannot use the microphone. Check that one is connected and allowed in your system settings.',
    },
    {
      name: 'an absent microphone',
      setup: (voice: ReturnType<typeof fakeVoice>) =>
        voice.capture.start.mockRejectedValue(new MicrophoneUnavailableError('NotFoundError')),
      text: 'Classify cannot use the microphone. Check that one is connected and allowed in your system settings.',
    },
  ])('explains $name in the title bar and records nothing', async ({ setup, text }) => {
    const voice = fakeVoice()
    setup(voice)
    const { input } = renderComposer({ voice: voice.deps })
    const host = titlebar()
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    const notice = within(host).getByRole('status')
    expect(within(notice).getByText(text)).toBeTruthy()
    expect(voice.api.push).not.toHaveBeenCalled()
    expect(voice.api.close).not.toHaveBeenCalled()
    expect(input.value).toBe('')
    expect(voiceButton('Voice input')).toBeTruthy()
    if (voice.api.open.mock.calls.length > 0) {
      expect(voice.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    }
  })

  it('says where to allow the microphone on macOS', async () => {
    ;(window as { classify?: unknown }).classify = { platform: 'darwin' }
    const voice = fakeVoice()
    voice.api.microphone.mockResolvedValue(false)
    renderComposer({ voice: voice.deps })
    const host = titlebar()
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    expect(
      within(host).getByText(
        'Classify cannot use the microphone. Allow it in System Settings > Privacy & Security > Microphone.',
      ),
    ).toBeTruthy()
    expect(voice.api.open).not.toHaveBeenCalled()
  })

  it('says when no speech was heard and leaves the draft alone', async () => {
    const voice = fakeVoice({ transcript: '' })
    const { input } = renderComposer({ voice: voice.deps })
    const host = titlebar()
    setComposerValue(input, 'Draft')
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(within(host).getByRole('status').textContent).toContain('No speech was heard.')
    expect(input.value).toBe('Draft')
  })

  it('reports a failed transcription with the server message as an error', async () => {
    const voice = fakeVoice()
    voice.api.close.mockResolvedValue({
      ok: false,
      code: 'failed',
      error: 'the built-in engine stopped',
    })
    const { input } = renderComposer({ voice: voice.deps })
    const host = titlebar()
    fireEvent.click(voiceButton('Voice input'))
    await settle()
    fireEvent.click(voiceButton('Stop recording'))
    await settle()
    expect(within(host).getByRole('alert').textContent).toContain(
      'Voice input failed. the built-in engine stopped',
    )
    expect(input.value).toBe('')
  })

  it('keeps one notice under the title however often it repeats, and lets it expire', async () => {
    vi.useFakeTimers()
    try {
      const voice = fakeVoice()
      voice.api.status.mockResolvedValue({
        ok: true,
        value: { stt: [{ ...NANO, ready: false, reason: 'not_installed' }] },
      })
      renderComposer({ voice: voice.deps })
      const host = titlebar()
      const flush = () => act(() => vi.advanceTimersByTimeAsync(0))

      fireEvent.click(voiceButton('Voice input'))
      await flush()
      await act(() => vi.advanceTimersByTimeAsync(2_500))
      fireEvent.click(voiceButton('Voice input'))
      await flush()
      expect(within(host).getAllByRole('status')).toHaveLength(1)
      const notice = within(host).getByRole('status')
      expect(notice.closest('.toast-host')?.getAttribute('data-placement')).toBe('titlebar')
      expect(notice.querySelector('svg.lucide-triangle-alert')?.getAttribute('aria-hidden')).toBe(
        'true',
      )
      expect(within(notice).getByRole('button', { name: 'Setup guide' })).toBeTruthy()

      await act(() => vi.advanceTimersByTimeAsync(3_000))
      expect(within(host).getAllByRole('status')).toHaveLength(1)
      await act(() => vi.advanceTimersByTimeAsync(5_000))
      expect(within(host).queryByRole('status')).toBeNull()
      expect(notice.hasAttribute('data-dismissing')).toBe(true)
      await act(() => vi.advanceTimersByTimeAsync(250))
      expect(host.contains(notice)).toBe(false)

      fireEvent.click(voiceButton('Voice input'))
      await flush()
      fireEvent.click(within(host).getByRole('button', { name: 'Dismiss' }))
      expect(within(host).queryByRole('status')).toBeNull()
      const closing = host.querySelector('.toast[data-dismissing]')
      expect(closing).not.toBeNull()
      fireEvent.click(voiceButton('Voice input'))
      await flush()
      expect(within(host).getByRole('status')).toBe(closing)
      fireEvent.click(within(host).getByRole('button', { name: 'Dismiss' }))
      await act(() => vi.advanceTimersByTimeAsync(250))
      expect(host.querySelector('.toast')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes a notice at once when motion is reduced', async () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    try {
      const voice = fakeVoice({ transcript: '' })
      renderComposer({ voice: voice.deps })
      const host = titlebar()
      fireEvent.click(voiceButton('Voice input'))
      await settle()
      fireEvent.click(voiceButton('Stop recording'))
      await settle()
      fireEvent.click(within(host).getByRole('button', { name: 'Dismiss' }))
      expect(host.querySelector('.toast')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('labels the microphone in Korean', () => {
    setCurrentLanguage('ko')
    renderComposer({ voice: fakeVoice().deps })
    expect(screen.getByRole('button', { name: '음성 입력' })).toBeTruthy()
  })
})

describe('Composer send latency instrumentation', () => {
  const scope: ComposerLatencyScope = {
    conversationKind: 'new',
    model: 'small',
    network: 'local',
    runtime: 'linux',
  }

  function renderInstrumented({
    running = false,
    stopping = false,
    intent = null as ComposerIntent | null,
    suggestion = null as ReplySuggestion | null,
    draftKey = null as string | null,
  }: {
    running?: boolean
    stopping?: boolean
    intent?: ComposerIntent | null
    suggestion?: ReplySuggestion | null
    draftKey?: string | null
  } = {}) {
    ;(window as { classify?: unknown }).classify = { sendLatency: true }
    const onSend = vi.fn()
    const onAbort = vi.fn()
    const handle = createRef<ComposerHandle>()
    const fake = fakeUploads()
    const element = (key: string | null) => (
      <Composer
        ref={handle}
        placeholder="Message Research"
        running={running}
        stopping={stopping}
        disabled={false}
        uploads={fake.uploads}
        onSend={onSend}
        onAbort={onAbort}
        intent={intent}
        suggestion={suggestion}
        draftKey={key}
        latencyScope={scope}
      />
    )
    const view = render(element(draftKey), {
      wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider>,
    })
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    return {
      onSend,
      onAbort,
      input,
      handle,
      uploads: fake,
      view,
      rerenderDraft: (key: string | null) => view.rerender(element(key)),
    }
  }

  function typeHangul(input: HTMLTextAreaElement, value: string) {
    fireEvent.change(input, { target: { value } })
    input.setSelectionRange(value.length, value.length)
    fireEvent.select(input)
  }

  it('does no acceptance or aggregate write when the flag is off', () => {
    const onSend = vi.fn()
    const onAbort = vi.fn()
    render(
      <Composer
        placeholder="Message Research"
        running={false}
        disabled={false}
        onSend={onSend}
        onAbort={onAbort}
        latencyScope={scope}
      />,
      { wrapper: ({ children }) => <UiProvider container={null}>{children}</UiProvider> },
    )
    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Research' })
    const write = vi.spyOn(Storage.prototype, 'setItem')
    typeHangul(input, '안녕')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안녕', [])
    expect(write).not.toHaveBeenCalled()
    expect(takeComposerSend()).toBeNull()
  })

  it('ignores tentative IME composition and Enter during composition, then counts the confirmed input', () => {
    const { input, onSend } = renderInstrumented()
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: 'ㅇ' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(takeComposerSend()).toBeNull()

    input.value = '안'
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안', [])
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ textKind: 'short', source: 'typed', scope })
    expect(accepted?.inputAt).not.toBeNull()
    expect(accepted?.acceptedAt ?? 0).toBeGreaterThanOrEqual(accepted?.inputAt ?? 0)
    expect(sendLatencyBuckets()).toEqual([])
  })

  it('keeps Shift+Enter as a newline and accepts Enter, click, and controlled sends the same way', () => {
    const { input, onSend } = renderInstrumented()
    typeHangul(input, '안녕')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    expect(input.value).toBe('안녕')
    expect(takeComposerSend()).toBeNull()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안녕', [])
    const byEnter = takeComposerSend()
    expect(byEnter).toMatchObject({ textKind: 'short', source: 'typed', scope })
    expect(byEnter?.inputAt).not.toBeNull()

    typeHangul(input, '잘 지내')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledTimes(2)
    expect(onSend).toHaveBeenLastCalledWith('잘 지내', [])
    const byClick = takeComposerSend()
    expect(byClick).toMatchObject({ textKind: 'short', source: 'typed', scope })
    expect(byClick?.inputAt).not.toBeNull()
  })

  it('classifies a pasted Korean draft as paste and clears the typed timestamp', () => {
    const { input, onSend } = renderInstrumented()
    typeHangul(input, '안녕')
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === 'text/plain' ? '하세요' : ''),
      },
    })
    fireEvent.change(input, { target: { value: '안녕하세요' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안녕하세요', [])
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ textKind: 'short', source: 'paste', scope })
    expect(accepted?.inputAt).toBeNull()
  })

  it('classifies an accepted suggestion as a suggestion, not typed input', async () => {
    const suggestion: ReplySuggestion = {
      id: 'sug-1',
      after: 12,
      text: '안녕하세요',
      cuts: [5],
      kind: 'instruction',
    }
    const { input, onSend } = renderInstrumented({ suggestion })
    await waitFor(() => expect(document.querySelector('.composer-ghost-rest')).not.toBeNull())
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('안녕하세요')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안녕하세요', [])
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ textKind: 'short', source: 'suggestion', scope })
    expect(accepted?.inputAt).toBeNull()
  })

  it('returns to typed input when editing after a suggestion', async () => {
    const suggestion: ReplySuggestion = {
      id: 'sug-2',
      after: 12,
      text: '안녕하세요',
      cuts: [5],
      kind: 'instruction',
    }
    const { input } = renderInstrumented({ suggestion })
    await waitFor(() => expect(document.querySelector('.composer-ghost-rest')).not.toBeNull())
    fireEvent.keyDown(input, { key: 'Tab' })
    typeHangul(input, '안녕하세요요')
    fireEvent.keyDown(input, { key: 'Enter' })
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ textKind: 'short', source: 'typed', scope })
    expect(accepted?.inputAt).not.toBeNull()
  })

  it('excludes edit and reply intents without changing onSend', () => {
    const reply = renderInstrumented({
      intent: { kind: 'reply', id: 'm1', sender: 'Bot', quote: 'Earlier message' },
    })
    typeHangul(reply.input, '안녕')
    fireEvent.keyDown(reply.input, { key: 'Enter' })
    expect(reply.onSend).toHaveBeenCalledExactlyOnceWith('안녕', [])
    expect(takeComposerSend()).toBeNull()
    cleanup()

    const edit = renderInstrumented({
      intent: { kind: 'edit', id: 'm1', text: '고칠 문장' },
    })
    typeHangul(edit.input, '안녕')
    fireEvent.keyDown(edit.input, { key: 'Enter' })
    expect(edit.onSend).toHaveBeenCalledOnce()
    expect(takeComposerSend()).toBeNull()
  })

  it('clears the typed timestamp on deletion and on slash text', () => {
    const deleted = renderInstrumented()
    typeHangul(deleted.input, '안녕')
    fireEvent.change(deleted.input, { target: { value: '안' } })
    fireEvent.keyDown(deleted.input, { key: 'Enter' })
    expect(deleted.onSend).toHaveBeenCalledExactlyOnceWith('안', [])
    const afterDelete = takeComposerSend()
    expect(afterDelete).toMatchObject({ source: 'other', scope })
    expect(afterDelete?.inputAt).toBeNull()
    cleanup()

    const slash = renderInstrumented()
    typeHangul(slash.input, '/안녕')
    fireEvent.keyDown(slash.input, { key: 'Enter' })
    expect(slash.onSend).toHaveBeenCalledExactlyOnceWith('/안녕', [])
    expect(takeComposerSend()).toBeNull()
  })

  it('excludes busy follow-ups and attachment sends', async () => {
    const running = renderInstrumented({ running: true })
    typeHangul(running.input, '안녕')
    fireEvent.keyDown(running.input, { key: 'Enter' })
    expect(running.onSend).toHaveBeenCalledExactlyOnceWith('안녕', [])
    expect(takeComposerSend()).toBeNull()
    cleanup()

    const attached = renderInstrumented()
    typeHangul(attached.input, '안녕')
    const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [file] } })
    await settle()
    fireEvent.keyDown(attached.input, { key: 'Enter' })
    expect(attached.onSend).toHaveBeenCalledOnce()
    expect(takeComposerSend()).toBeNull()
  })

  it('resets the confirmed input timestamp when navigating to another draft', () => {
    let clock = 10
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { input, rerenderDraft } = renderInstrumented({ draftKey: 'chat:a' })
    typeHangul(input, '안녕')
    clock = 40
    rerenderDraft('chat:b')
    clock = 90
    typeHangul(input, '하세요')
    fireEvent.keyDown(input, { key: 'Enter' })
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ source: 'typed', scope })
    expect(accepted?.inputAt).toBe(90)
    expect(accepted?.acceptedAt).toBe(90)
  })

  it('counts the confirmation time when the final syllable arrived during composition', () => {
    let clock = 10
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { input, onSend } = renderInstrumented()
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '안' } })
    clock = 30
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledExactlyOnceWith('안', [])
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ source: 'typed', scope })
    expect(accepted?.inputAt).toBe(30)
    expect(accepted?.acceptedAt).toBe(30)
  })

  it('keeps the previous confirmed timestamp when composition is cancelled', () => {
    let clock = 10
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { input } = renderInstrumented()
    typeHangul(input, '안녕')
    clock = 20
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '안녕ㅇ' } })
    input.value = '안녕'
    clock = 40
    fireEvent.compositionEnd(input)
    clock = 50
    fireEvent.keyDown(input, { key: 'Enter' })
    const accepted = takeComposerSend()
    expect(accepted).toMatchObject({ source: 'typed', scope })
    expect(accepted?.inputAt).toBe(10)
    expect(accepted?.acceptedAt).toBe(50)
  })

  it('offers one fresh acceptance per repeated send without sending twice', () => {
    let clock = 10
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { input, onSend } = renderInstrumented()
    typeHangul(input, '안녕')
    clock = 20
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(takeComposerSend()).toMatchObject({ source: 'typed', inputAt: 10, acceptedAt: 20 })
    expect(takeComposerSend()).toBeNull()
    clock = 30
    typeHangul(input, '잘 가')
    clock = 40
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(2)
    expect(onSend).toHaveBeenNthCalledWith(1, '안녕', [])
    expect(onSend).toHaveBeenNthCalledWith(2, '잘 가', [])
    expect(takeComposerSend()).toMatchObject({ source: 'typed', inputAt: 30, acceptedAt: 40 })
  })

  it('ignores a late fill after send and clears pending acceptance on unmount', () => {
    const { input, onSend, handle, view } = renderInstrumented()
    typeHangul(input, '안녕')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(takeComposerSend()).not.toBeNull()
    handle.current?.setText('늦은 응답')
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(takeComposerSend()).toBeNull()
    view.unmount()

    const second = renderInstrumented()
    typeHangul(second.input, '안녕')
    fireEvent.keyDown(second.input, { key: 'Enter' })
    expect(second.onSend).toHaveBeenCalledTimes(1)
    second.view.unmount()
    expect(takeComposerSend()).toBeNull()
  })
})
