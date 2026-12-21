import { readFile } from 'node:fs/promises'
import { CLIPBOARD_MAX_IMAGE_BYTES } from '../../shared/clipboard'
import { parseServerMediaRef } from '../../shared/local-files'
import type { MediaResult } from './ipc'
import { resolveLocalFile } from './paths'

type LocalImageBytes = { ok: true; bytes: Buffer } | { ok: false; error: string }

export async function readLocalImageBytes(
  raw: string,
  serverMedia?: (ref: string) => Promise<MediaResult>,
): Promise<LocalImageBytes> {
  let path: unknown = raw
  if (parseServerMediaRef(raw)) {
    if (!serverMedia) return { ok: false, error: 'Not connected to a Classify Server.' }
    const cached = await serverMedia(raw)
    if (!cached.ok) return cached
    path = cached.path
  }
  const resolved = resolveLocalFile(path)
  if (typeof resolved === 'string') return { ok: false, error: resolved }
  if (resolved.size > CLIPBOARD_MAX_IMAGE_BYTES) {
    return { ok: false, error: 'Image is too large to copy.' }
  }
  try {
    return { ok: true, bytes: await readFile(resolved.path) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
