// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalFileOpenResult, LocalFilesApi } from '../../shared/local-files'
import { openFile } from './openFile'
import { listToasts, resetToasts } from './toasts'

type Files = Pick<LocalFilesApi, 'open' | 'openWith' | 'reveal' | 'saveToDownloads'>

function install(platform: string, files: Partial<Files>) {
  const all: Files = {
    open: vi.fn(async (): Promise<LocalFileOpenResult> => ({ ok: true })),
    openWith: vi.fn(async () => ({ ok: true as const })),
    reveal: vi.fn(async () => true),
    saveToDownloads: vi.fn(async () => ({ ok: true as const })),
    ...files,
  }
  Object.assign(window, { classify: { platform, localFiles: all } })
  return all
}

beforeEach(() => resetToasts())

afterEach(() => {
  Reflect.deleteProperty(window, 'classify')
  resetToasts()
})

describe('openFile', () => {
  it('offers Show in Finder and Open with when no app can open the type', async () => {
    const files = install('darwin', {
      open: vi.fn(async () => ({ ok: false, error: 'x', reason: 'no-app' }) as const),
    })

    await openFile('/tmp/plan.hwp', 'plan.hwp')

    const [toast] = listToasts()
    expect(toast?.message).toBe('No app can open this file (.hwp).')
    expect(toast?.action?.label).toBe('Show in Finder')
    expect(toast?.secondaryAction?.label).toBe('Open with…')
    toast?.action?.run()
    expect(files.reveal).toHaveBeenCalledWith('/tmp/plan.hwp', 'plan.hwp')
    toast?.secondaryAction?.run()
    expect(files.openWith).toHaveBeenCalledWith('/tmp/plan.hwp', 'plan.hwp')
  })

  it('hides Open with where the system has no app chooser', async () => {
    install('linux', {
      open: vi.fn(async () => ({ ok: false, error: 'x', reason: 'no-app' }) as const),
    })

    await openFile('/tmp/plan.hwp')

    const [toast] = listToasts()
    expect(toast?.action?.label).toBe('Show in folder')
    expect(toast?.secondaryAction).toBeUndefined()
  })

  it('tells the person a local file is missing and offers its folder', async () => {
    const files = install('darwin', {
      open: vi.fn(async () => ({ ok: false, error: 'x', reason: 'missing' }) as const),
    })

    await openFile('/tmp/gone.txt')

    const [toast] = listToasts()
    expect(toast?.message).toBe("This file can't be found.")
    toast?.action?.run()
    expect(files.reveal).toHaveBeenCalledWith('/tmp/gone.txt')
  })

  it('offers Download and open for a server file that could not be fetched', async () => {
    const ref = `media://${'a'.repeat(64)}`
    const open = vi
      .fn<Files['open']>()
      .mockResolvedValueOnce({ ok: false, error: 'x', reason: 'remote' })
      .mockResolvedValue({ ok: true })
    install('darwin', { open })

    await openFile(ref, 'a.pdf')

    const [toast] = listToasts()
    expect(toast?.message).toBe('This file is on your Classify Server.')
    expect(toast?.action?.label).toBe('Download and open')
    toast?.action?.run()
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2))
  })

  it('says a server file opened read-only and offers Save to Downloads', async () => {
    const ref = `media://${'a'.repeat(64)}`
    const files = install('darwin', {})

    await openFile(ref, 'a.pdf')

    const [toast] = listToasts()
    expect(toast?.action?.label).toBe('Save to Downloads')
    toast?.action?.run()
    expect(files.saveToDownloads).toHaveBeenCalledWith(ref, 'a.pdf')
  })

  it('stays quiet when a local file opens', async () => {
    install('darwin', {})

    await openFile('/tmp/a.txt', 'a.txt')

    expect(listToasts()).toHaveLength(0)
  })
})
