import type { Attachment } from '@chaeyn/classify-protocol'

export const PASTE_MAX_BYTES = 20 * 1024 * 1024

export type UploadSource =
  | { kind: 'path'; path: string; mimeType: string }
  | { kind: 'bytes'; name: string; mimeType: string; data: Uint8Array }

export type UploadRequest = { upload: string; source: UploadSource }

export type UploadProgress = { upload: string; sent: number; total: number }

export type ServerMediaUpload = { ok: true; attachment: Attachment } | { ok: false; error: string }

export type MediaUploadApi = {
  upload(
    request: UploadRequest,
    onProgress: (progress: UploadProgress) => void,
  ): Promise<ServerMediaUpload>
  cancelUpload(upload: string): Promise<void>
}

export const MEDIA_UPLOAD_CHANNELS = {
  start: 'media-upload:start',
  cancel: 'media-upload:cancel',
  progress: 'media-upload:progress',
} as const

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isUploadId(value: unknown): value is string {
  return typeof value === 'string' && UPLOAD_ID.test(value)
}

const MIB = 1024 * 1024
const GIB = 1024 * MIB

export function limitLabel(bytes: number): string {
  if (bytes >= GIB && bytes % GIB === 0) return `${String(bytes / GIB)} GB`
  return `${String(Math.round(bytes / MIB))} MB`
}
