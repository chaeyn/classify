import { readFile } from 'node:fs/promises'
import type { ArtifactFile } from '@chaeyn/classify-protocol'
import {
  ARTIFACT_PATHS,
  artifactContentSecurityPolicy,
  artifactMediaId,
  artifactPathname,
  resolveArtifactFile,
} from '../shared/artifacts'
import { artifactLoadErrorPage } from './artifact-pages'
import { nfc } from '../shared/nfc'

type ArtifactBundleFile = {
  readonly path: string
  readonly mediaId: string
  readonly mimeType: string
  readonly size: number
}

type StoredBundle = {
  readonly seq: number
  readonly files: readonly ArtifactBundleFile[]
}

const bundles = new Map<string, StoredBundle>()

export function noteArtifactAttachment(
  mediaId: string,
  files: readonly ArtifactFile[] | undefined,
  seq: number,
): void {
  const current = bundles.get(mediaId)
  if (current && current.seq > seq) return
  if (files && files.length > 0) {
    bundles.set(mediaId, {
      seq,
      files: files.map((file) => ({
        path: nfc(file.path),
        mediaId: file.mediaId,
        mimeType: file.mimeType,
        size: file.size,
      })),
    })
    return
  }
  if (current && current.seq === seq) return
  bundles.delete(mediaId)
}

export function artifactBundle(mediaId: string): readonly ArtifactBundleFile[] | null {
  return bundles.get(mediaId)?.files ?? null
}

export function clearArtifactBundles(): void {
  bundles.clear()
}

type FileDeps = {
  resolve(mediaId: string): Promise<string | null | { error: string }>
  read?: (path: string) => Promise<Uint8Array>
}

export async function artifactFileResponse(url: string, deps: FileDeps): Promise<Response | null> {
  if (pathHasDotDot(url)) return textResponse(403, "A path may not contain '..'.")
  const id = artifactMediaId(url)
  if (!id) return null
  const pathname = artifactPathname(url)
  if (!pathname) return null
  if (pathname.split('/').includes('..')) return textResponse(403, "A path may not contain '..'.")
  if (ARTIFACT_PATHS.includes(pathname)) return null
  const bundle = artifactBundle(id)
  if (!bundle) return null
  const rel = nfc(pathname.startsWith('/') ? pathname.slice(1) : pathname)
  const file = bundle.find((item) => nfc(item.path) === rel)
  if (!file) return textResponse(404, 'Not found')
  const located = await resolveArtifactFile(deps.resolve, file.mediaId)
  if (!('path' in located)) return loadError(located.error)
  const bytes = await (deps.read ?? readFile)(located.path)
  return new Response(new Uint8Array(bytes), { headers: fileHeaders(file.mimeType) })
}

function fileHeaders(mime: string): Record<string, string> {
  return {
    'content-type': contentType(mime),
    'content-security-policy': artifactContentSecurityPolicy(),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  }
}

function loadError(reason: string): Response {
  return new Response(artifactLoadErrorPage(reason), {
    status: 404,
    headers: fileHeaders('text/html'),
  })
}

function textResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: fileHeaders('text/plain'),
  })
}

function contentType(mime: string): string {
  const [rawType, ...rest] = mime.split(';')
  const type = rawType?.trim().toLowerCase() || 'application/octet-stream'
  const params = rest.join(';').trim()
  if (/charset\s*=/i.test(params)) return `${type}; ${params}`
  const textual =
    type.startsWith('text/') || type === 'application/json' || type === 'application/javascript'
  return textual ? `${type}; charset=utf-8` : type
}

export function pathHasDotDot(raw: string): boolean {
  const scheme = raw.indexOf('://')
  const rest = scheme === -1 ? raw : raw.slice(scheme + 3)
  const path = rest.split(/[?#]/)[0] ?? rest
  let current = path
  for (let pass = 0; pass < 3; pass += 1) {
    if (current.split(/[/\\]/).includes('..')) return true
    if (pass === 2) return false
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      return false
    }
    if (decoded === current) return false
    current = decoded
  }
  return false
}
