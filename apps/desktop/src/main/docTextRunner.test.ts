import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { DocTextError } from '../../../server/src/doc-text/errors.js'
import { docTextInWorker, type DocTextReply, type DocTextWorker } from './docTextRunner'
import { docTextReply } from './docTextWorker'

type Listeners = {
  message?: (reply: DocTextReply) => void
  error?: (error: unknown) => void
  exit?: (code: number) => void
}

function fakeWorker(onPost: (bytes: Uint8Array, listeners: Listeners) => void) {
  const listeners: Listeners = {}
  const terminate = vi.fn()
  const posted: { bytes: Uint8Array; transfer: ArrayBuffer[] }[] = []
  const worker = {
    once: (event: keyof Listeners, listener: never) => {
      listeners[event] = listener
    },
    postMessage: (bytes: Uint8Array, transfer: ArrayBuffer[]) => {
      posted.push({ bytes, transfer })
      onPost(bytes, listeners)
    },
    terminate,
  } as DocTextWorker
  return { worker, terminate, posted }
}

const fixture = (name: string) =>
  readFile(new URL(`../../../server/src/doc-text/fixtures/${name}`, import.meta.url))

describe('docTextReply', () => {
  it('reads the text of an office file', async () => {
    expect(docTextReply(await fixture('plan.docx'))).toEqual({
      ok: true,
      text: ['Quarterly plan', 'Owner:\tTest Person', 'First line', 'Second line <draft>'].join(
        '\n',
      ),
    })
  })

  it('passes on why a file has no text', () => {
    const reply = docTextReply(new Uint8Array([0, 1, 2]))
    expect(reply.ok).toBe(false)
    expect(reply).toMatchObject({ reason: expect.stringContaining('Classify reads') })
  })
})

describe('docTextInWorker', () => {
  it('hands the worker its own copy of the bytes and returns the text', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const { worker, terminate, posted } = fakeWorker((_bytes, listeners) =>
      listeners.message?.({ ok: true, text: 'Plan' }),
    )
    await expect(docTextInWorker(bytes, () => worker)).resolves.toBe('Plan')
    expect(posted).toHaveLength(1)
    expect([...(posted[0]?.bytes ?? [])]).toEqual([1, 2, 3])
    expect(posted[0]?.bytes.buffer).not.toBe(bytes.buffer)
    expect(posted[0]?.transfer).toEqual([posted[0]?.bytes.buffer])
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('runs the real extraction through the reply shape', async () => {
    const { worker } = fakeWorker((bytes, listeners) => listeners.message?.(docTextReply(bytes)))
    await expect(docTextInWorker(await fixture('plan.docx'), () => worker)).resolves.toContain(
      'Quarterly plan',
    )
  })

  it('rejects with the extractor error for a file that has no text', async () => {
    const { worker, terminate } = fakeWorker((_bytes, listeners) =>
      listeners.message?.({ ok: false, reason: 'this zip is not a document' }),
    )
    const failed = docTextInWorker(new Uint8Array(1), () => worker)
    await expect(failed).rejects.toBeInstanceOf(DocTextError)
    await expect(failed).rejects.toThrow('this zip is not a document')
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('rejects with a plain error when the extraction fails another way', async () => {
    const { worker } = fakeWorker((_bytes, listeners) =>
      listeners.message?.({ ok: false, reason: null }),
    )
    const failed = docTextInWorker(new Uint8Array(1), () => worker)
    await expect(failed).rejects.not.toBeInstanceOf(DocTextError)
    await expect(failed).rejects.toThrow('the text could not be read')
  })

  it('rejects when the worker crashes or stops without a reply', async () => {
    const crashed = fakeWorker((_bytes, listeners) => listeners.error?.(new Error('out of memory')))
    await expect(docTextInWorker(new Uint8Array(1), () => crashed.worker)).rejects.toThrow(
      'out of memory',
    )
    expect(crashed.terminate).toHaveBeenCalledTimes(1)
    const stopped = fakeWorker((_bytes, listeners) => listeners.exit?.(1))
    await expect(docTextInWorker(new Uint8Array(1), () => stopped.worker)).rejects.toThrow(
      'stopped with code 1',
    )
  })
})
