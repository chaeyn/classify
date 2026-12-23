import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  ATTACHMENT_MAX_BYTES,
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_PART_BYTES,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_SIZE_HEADER,
  MEDIA_URL_TTL_SECONDS,
  encodeMediaName,
  fileNameFromContentDisposition,
  mediaSignedText,
  mediaUploadPartPath,
  mediaUploadPath,
  nfc,
  type Attachment,
  type MediaSignedMethod,
} from '@chaeyn/classify-protocol'
import { t } from '../../shared/i18n'
import { parseServerMediaRef } from '../../shared/local-files'
import { limitLabel, type ServerMediaUpload, type UploadSource } from '../../shared/media-upload'
import {
  copyCached,
  extensionOfName,
  extensionOfType,
  findCached,
  MEDIA_CACHE_BYTES,
  streamCached,
  touchCached,
  writeCached,
} from '../local-files/cache'

export type { ServerMediaUpload } from '../../shared/media-upload'

const IDLE_TIMEOUT_MS = 60_000
const DISCARD_TIMEOUT_MS = 10_000
const BYTES_CHUNK = 256 * 1024
const SIGNED_FOR_SECONDS = Math.floor(MEDIA_URL_TTL_SECONDS / 2)
const MEDIA_ID = /^[0-9a-f]{64}$/
const OCTET_STREAM = 'application/octet-stream'
const NOT_CONNECTED = 'Not connected to a Classify Server.'

type ServerMediaTarget = { url: string; device: string }

export type MediaFetch = (url: string, init: RequestInit & { duplex?: 'half' }) => Promise<Response>

type ServerMediaDeps = {
  cacheDir: string
  target(): ServerMediaTarget | null
  sign(text: string): string
  headers(url: string): Record<string, string> | undefined
  fetch: MediaFetch
  now?: () => number
  maxBytes?: number
  partBytes?: number
  idleMs?: number
  cacheBytes?: number
}

type ServerMediaResult = { ok: true; path: string } | { ok: false; error: string }

type UploadOptions = {
  id?: string
  onProgress?: (sent: number, total: number) => void
}

export type ServerMedia = {
  upload(source: UploadSource, options?: UploadOptions): Promise<ServerMediaUpload>
  cancel(id: string): void
  resolve(ref: string): Promise<ServerMediaResult>
}

type Chunks = { next(): Promise<IteratorResult<Uint8Array>>; stop(): void }

type Body = {
  name: string
  type: string
  size: number
  read(start: number, end: number): Chunks
}

type Reply = { status: number; body: unknown }

class Stalled extends Error {}

class Changed extends Error {}

export function serverMediaUrl(serverUrl: string, pathname: string): string {
  const url = new URL(serverUrl)
  url.protocol = url.protocol === 'wss:' || url.protocol === 'https:' ? 'https:' : 'http:'
  url.pathname = pathname
  url.search = ''
  url.hash = ''
  return url.toString()
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause instanceof Error ? error.cause.message : error.message
}

function causedBy(error: unknown, kind: typeof Changed): boolean {
  for (let at: unknown = error; at instanceof Error; at = at.cause) {
    if (at instanceof kind) return true
  }
  return false
}

function refusalText(reply: Reply): string {
  const message = (reply.body as { error?: { message?: unknown } } | null)?.error?.message
  return typeof message === 'string' && message.trim() !== ''
    ? message
    : `the server answered ${String(reply.status)}`
}

function storedAttachment(body: unknown): Attachment | null {
  if (typeof body !== 'object' || body === null) return null
  const { id, name, type, size } = body as Record<string, unknown>
  if (typeof id !== 'string' || !MEDIA_ID.test(id)) return null
  if (typeof name !== 'string' || typeof type !== 'string') return null
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null
  return { media: id, name, type, size }
}

function receivedOf(body: unknown): number | null {
  const received = (body as { received?: unknown } | null)?.received
  return typeof received === 'number' && Number.isSafeInteger(received) ? received : null
}

function fileChunks(path: string, start: number, end: number): Chunks {
  if (end <= start) return byteChunks(new Uint8Array(0), 0, 0)
  const stream = createReadStream(path, { start, end: end - 1 })
  const iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
  return { next: () => iterator.next(), stop: () => stream.destroy() }
}

function byteChunks(data: Uint8Array, start: number, end: number): Chunks {
  let at = start
  let stopped = false
  return {
    next: async () => {
      if (stopped || at >= end) return { done: true, value: undefined }
      const value = data.subarray(at, Math.min(end, at + BYTES_CHUNK))
      at += value.byteLength
      return { done: false, value }
    },
    stop: () => {
      stopped = true
    },
  }
}

async function openSource(
  source: UploadSource,
  maxBytes: number,
): Promise<{ ok: true; body: Body } | { ok: false; error: string }> {
  const type = source.mimeType.trim() || OCTET_STREAM
  if (source.kind === 'bytes') {
    const { data } = source
    const name = nfc(source.name)
    if (data.byteLength > maxBytes) {
      return {
        ok: false,
        error: t('composer.upload.tooLarge', { name, limit: limitLabel(maxBytes) }),
      }
    }
    return {
      ok: true,
      body: {
        name,
        type,
        size: data.byteLength,
        read: (start, end) => byteChunks(data, start, end),
      },
    }
  }
  const { path } = source
  const name = nfc(basename(path))
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return { ok: false, error: t('composer.upload.unreadable', { name }) }
  if (info.size > maxBytes) {
    return {
      ok: false,
      error: t('composer.upload.tooLarge', { name, limit: limitLabel(maxBytes) }),
    }
  }
  return {
    ok: true,
    body: { name, type, size: info.size, read: (start, end) => fileChunks(path, start, end) },
  }
}

function countedStream(
  chunks: Chunks,
  length: number,
  onChunk: (bytes: number) => void,
): ReadableStream<Uint8Array> {
  let seen = 0
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await chunks.next()
        if (next.done) {
          if (seen === length) controller.close()
          else controller.error(new Changed())
          return
        }
        seen += next.value.byteLength
        if (seen > length) {
          controller.error(new Changed())
          return
        }
        onChunk(next.value.byteLength)
        controller.enqueue(next.value)
      },
      cancel() {
        chunks.stop()
      },
    },
    { highWaterMark: 0 },
  )
}

export function createServerMedia(deps: ServerMediaDeps): ServerMedia {
  const now = deps.now ?? Date.now
  const maxBytes = deps.maxBytes ?? ATTACHMENT_MAX_BYTES
  const partBytes = deps.partBytes ?? MEDIA_PART_BYTES
  const idleMs = deps.idleMs ?? IDLE_TIMEOUT_MS
  const cacheBytes = deps.cacheBytes ?? MEDIA_CACHE_BYTES
  const inflight = new Map<string, Promise<ServerMediaResult>>()
  const active = new Map<string, AbortController>()

  const signed = (target: ServerMediaTarget, method: MediaSignedMethod, pathname: string) => {
    const expires = Math.floor(now() / 1000) + SIGNED_FOR_SECONDS
    const signature = deps.sign(
      mediaSignedText({ method, pathname, expires, device: target.device }),
    )
    return {
      ...deps.headers(target.url),
      [MEDIA_DEVICE_HEADER]: target.device,
      [MEDIA_EXPIRES_HEADER]: String(expires),
      [MEDIA_SIGNATURE_HEADER]: signature,
    }
  }

  const idleWatch = (cancel: AbortSignal | null) => {
    const idle = new AbortController()
    let timer = setTimeout(() => idle.abort(new Stalled()), idleMs)
    return {
      signal: cancel ? AbortSignal.any([cancel, idle.signal]) : idle.signal,
      stalled: () => idle.signal.aborted,
      touch: () => {
        clearTimeout(timer)
        timer = setTimeout(() => idle.abort(new Stalled()), idleMs)
      },
      stop: () => clearTimeout(timer),
    }
  }

  const put = async (
    target: ServerMediaTarget,
    pathname: string,
    headers: Record<string, string>,
    chunks: Chunks,
    length: number,
    cancel: AbortSignal,
    onChunk: (bytes: number) => void,
  ): Promise<Reply> => {
    const watch = idleWatch(cancel)
    const stop = () => chunks.stop()
    watch.signal.addEventListener('abort', stop, { once: true })
    try {
      const response = await deps.fetch(serverMediaUrl(target.url, pathname), {
        method: 'PUT',
        headers: {
          ...signed(target, 'PUT', pathname),
          ...headers,
          'content-length': String(length),
        },
        body: countedStream(chunks, length, (bytes) => {
          watch.touch()
          onChunk(bytes)
        }),
        duplex: 'half',
        redirect: 'error',
        signal: watch.signal,
      })
      const body: unknown = await response.json().catch(() => null)
      return { status: response.status, body }
    } catch (error) {
      if (watch.stalled()) throw new Stalled()
      throw error
    } finally {
      watch.signal.removeEventListener('abort', stop)
      chunks.stop()
      watch.stop()
    }
  }

  const discard = async (target: ServerMediaTarget, id: string): Promise<void> => {
    const pathname = mediaUploadPath(id)
    await deps
      .fetch(serverMediaUrl(target.url, pathname), {
        method: 'DELETE',
        headers: signed(target, 'DELETE', pathname),
        redirect: 'error',
        signal: AbortSignal.timeout(DISCARD_TIMEOUT_MS),
      })
      .then((response) => response.body?.cancel())
      .catch(() => undefined)
  }

  const finished = (name: string, reply: Reply): ServerMediaUpload => {
    if (reply.status < 200 || reply.status >= 300) {
      return {
        ok: false,
        error: t('composer.upload.refused', { name, reason: refusalText(reply) }),
      }
    }
    const attachment = storedAttachment(reply.body)
    if (!attachment) {
      return {
        ok: false,
        error: t('composer.upload.refused', { name, reason: t('composer.upload.unexpected') }),
      }
    }
    return { ok: true, attachment }
  }

  const single = (
    target: ServerMediaTarget,
    body: Body,
    cancel: AbortSignal,
    onChunk: (bytes: number) => void,
  ): Promise<Reply> =>
    put(
      target,
      '/media',
      { 'content-type': body.type, [MEDIA_NAME_HEADER]: encodeMediaName(body.name) },
      body.read(0, body.size),
      body.size,
      cancel,
      onChunk,
    )

  const chunked = async (
    target: ServerMediaTarget,
    id: string,
    body: Body,
    cancel: AbortSignal,
    onChunk: (bytes: number) => void,
  ): Promise<ServerMediaUpload> => {
    for (let part = 0, start = 0; ; part += 1, start += partBytes) {
      const end = Math.min(body.size, start + partBytes)
      const first: Record<string, string> =
        part === 0
          ? {
              'content-type': body.type,
              [MEDIA_NAME_HEADER]: encodeMediaName(body.name),
              [MEDIA_SIZE_HEADER]: String(body.size),
            }
          : {}
      const reply = await put(
        target,
        mediaUploadPartPath(id, part),
        first,
        body.read(start, end),
        end - start,
        cancel,
        onChunk,
      )
      if (end === body.size) return finished(body.name, reply)
      if (reply.status === 202 && receivedOf(reply.body) === end) continue
      const reason =
        reply.status >= 200 && reply.status < 300
          ? t('composer.upload.unexpected')
          : refusalText(reply)
      return { ok: false, error: t('composer.upload.refused', { name: body.name, reason }) }
    }
  }

  const keepCached = async (attachment: Attachment, source: UploadSource): Promise<void> => {
    const cached = await findCached(deps.cacheDir, attachment.media)
    if (cached) {
      await touchCached(cached)
      return
    }
    const name = `${attachment.media}${extensionOfName(attachment.name) || extensionOfType(attachment.type)}`
    if (source.kind === 'bytes') await writeCached(deps.cacheDir, name, source.data, cacheBytes)
    else if (attachment.size <= partBytes) {
      await copyCached(deps.cacheDir, name, source.path, cacheBytes)
    }
  }

  const upload = async (
    id: string,
    source: UploadSource,
    cancel: AbortSignal,
    onProgress: UploadOptions['onProgress'],
  ): Promise<ServerMediaUpload> => {
    const target = deps.target()
    if (!target) return { ok: false, error: t('composer.upload.notConnected') }
    const opened = await openSource(source, maxBytes)
    if (!opened.ok) return opened
    const { body } = opened
    const cancelled = (): ServerMediaUpload => ({
      ok: false,
      error: t('composer.upload.cancelled', { name: body.name }),
    })
    if (cancel.aborted) return cancelled()
    let sent = 0
    const onChunk = (bytes: number) => {
      sent += bytes
      onProgress?.(sent, body.size)
    }
    const many = body.size > partBytes
    let result: ServerMediaUpload
    try {
      result = many
        ? await chunked(target, id, body, cancel, onChunk)
        : finished(body.name, await single(target, body, cancel, onChunk))
    } catch (error) {
      result = cancel.aborted
        ? cancelled()
        : {
            ok: false,
            error: causedBy(error, Changed)
              ? t('composer.upload.changed', { name: body.name })
              : t('composer.upload.failed', {
                  name: body.name,
                  reason:
                    error instanceof Stalled
                      ? t('composer.upload.stalled', { seconds: Math.ceil(idleMs / 1000) })
                      : errorText(error),
                }),
          }
    }
    if (!result.ok) {
      if (many) await discard(target, id)
      return result
    }
    await keepCached(result.attachment, source).catch(() => undefined)
    return result
  }

  const download = async (id: string, target: ServerMediaTarget): Promise<ServerMediaResult> => {
    const pathname = `/media/${id}`
    const watch = idleWatch(null)
    try {
      const response = await deps.fetch(serverMediaUrl(target.url, pathname), {
        headers: signed(target, 'GET', pathname),
        redirect: 'error',
        signal: watch.signal,
      })
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null)
        return { ok: false, error: refusalText({ status: response.status, body }) }
      }
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes || !response.body) {
        await response.body?.cancel()
        return { ok: false, error: 'The file is too large.' }
      }
      const ext =
        extensionOfName(
          fileNameFromContentDisposition(response.headers.get('content-disposition')),
        ) || extensionOfType(response.headers.get('content-type') ?? '')
      const path = await streamCached(deps.cacheDir, `${id}${ext}`, response.body, {
        limit: cacheBytes,
        maxBytes,
        onChunk: watch.touch,
      })
      return path ? { ok: true, path } : { ok: false, error: 'The file is too large.' }
    } finally {
      watch.stop()
    }
  }

  return {
    upload(source, options = {}) {
      const id = options.id ?? randomUUID()
      if (active.has(id)) return Promise.resolve({ ok: false, error: 'That upload is running.' })
      const cancel = new AbortController()
      active.set(id, cancel)
      return upload(id, source, cancel.signal, options.onProgress).finally(() => active.delete(id))
    },
    cancel(id) {
      active.get(id)?.abort()
    },
    async resolve(ref) {
      const id = parseServerMediaRef(ref)
      if (!id) return { ok: false, error: 'Not a Classify Server media reference.' }
      const cached = await findCached(deps.cacheDir, id)
      if (cached) {
        await touchCached(cached)
        return { ok: true, path: cached }
      }
      const target = deps.target()
      if (!target) return { ok: false, error: NOT_CONNECTED }
      const pending = inflight.get(id)
      if (pending) return pending
      const run = download(id, target)
        .catch((error: unknown) => ({ ok: false as const, error: errorText(error) }))
        .finally(() => inflight.delete(id))
      inflight.set(id, run)
      return run
    },
  }
}
