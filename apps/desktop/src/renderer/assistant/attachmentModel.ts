import { ATTACHMENT_MAX_BYTES, type Attachment } from '@chaeyn/classify-protocol'
import type { AttachmentInfo } from '../../shared/assistant'
import type { FilePreviewTarget } from '../../shared/file-preview'
import { PASTE_MAX_BYTES, type UploadSource } from '../../shared/media-upload'
import { nfc } from '../../shared/nfc'
import { isHttpUrl } from '../../shared/browser'
import {
  isRemoteMedia,
  parseLocalFilePath,
  parseServerMediaRef,
  MESSAGE_IMAGE_MAX_EDGE,
  PREVIEW_MAX_EDGE,
  THUMB_MAX_EDGE,
} from '../../shared/local-files'
import type { IconName } from './icons'

export type PreviewImage = {
  src: string
  name: string
  size: number
  mimeType: string
  alt: string
  localPath?: string | null
  openUrl?: string | null
}

type FileKind =
  | 'image'
  | 'pdf'
  | 'text'
  | 'code'
  | 'archive'
  | 'audio'
  | 'video'
  | 'spreadsheet'
  | 'document'
  | 'generic'

const CODE_EXT =
  /\.(?:tsx?|jsx?|mjs|cjs|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|fish|ps1|sql|graphql|r|lua|toml|yaml|yml|json|jsonc|xml|html|css|scss|less|vue|svelte|dart|scala|clj|ex|exs|erl|hs|ml|mli|nim|zig|dockerfile|makefile)$/i

const ARCHIVE_EXT = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar|cab)$/i
const AUDIO_EXT = /\.(?:mp3|wav|flac|aac|ogg|m4a|wma|aiff)$/i
const VIDEO_EXT = /\.(?:mp4|mov|mkv|webm|avi|m4v|wmv|flv)$/i
const SPREADSHEET_EXT = /\.(?:xlsx?|xls|csv|tsv|ods)$/i
const DOCUMENT_EXT = /\.(?:docx?|odt|rtf|pages)$/i
const TEXT_EXT = /\.(?:txt|md|markdown|mdx|rst|log|text)$/i
const PDF_EXT = /\.pdf$/i
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|heic|heif|svg|bmp|avif)$/i

export function isImageMime(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith('image/')
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

function isImageFileName(name: string): boolean {
  return IMAGE_EXT.test(name)
}

export function isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  return isImageMime(file.type) || isImageFileName(file.name)
}

export function mimeTypeOfFile(file: Pick<File, 'name' | 'type'>): string {
  if (file.type) return file.type
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase()
  if (ext && IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext]
  return 'application/octet-stream'
}

export function fileKindOf(attachment: Pick<AttachmentInfo, 'name' | 'mimeType'>): FileKind {
  const mime = attachment.mimeType.toLowerCase()
  const name = attachment.name

  if (isImageMime(mime) || IMAGE_EXT.test(name)) return 'image'
  if (mime === 'application/pdf' || PDF_EXT.test(name)) return 'pdf'
  if (
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime === 'text/csv' ||
    SPREADSHEET_EXT.test(name)
  ) {
    return 'spreadsheet'
  }
  if (
    mime.includes('word') ||
    mime === 'application/msword' ||
    mime.includes('opendocument.text') ||
    DOCUMENT_EXT.test(name)
  ) {
    return 'document'
  }
  if (mime.startsWith('audio/') || AUDIO_EXT.test(name)) return 'audio'
  if (mime.startsWith('video/') || VIDEO_EXT.test(name)) return 'video'
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('x-7z') ||
    mime.includes('rar') ||
    ARCHIVE_EXT.test(name)
  ) {
    return 'archive'
  }
  if (
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('python') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime.startsWith('text/x-') ||
    CODE_EXT.test(name)
  ) {
    return 'code'
  }
  if (mime.startsWith('text/') || mime.includes('markdown') || TEXT_EXT.test(name)) {
    return 'text'
  }
  return 'generic'
}

export function fileKindIcon(kind: FileKind): IconName {
  switch (kind) {
    case 'image':
      return 'image'
    case 'pdf':
      return 'filePdf'
    case 'text':
      return 'fileText'
    case 'code':
      return 'fileCode'
    case 'archive':
      return 'fileArchive'
    case 'audio':
      return 'fileAudio'
    case 'video':
      return 'fileVideo'
    case 'spreadsheet':
      return 'fileSpreadsheet'
    case 'document':
      return 'fileDocument'
    default:
      return 'file'
  }
}

export function localPathOf(attachment: AttachmentInfo): string | null {
  if (attachment.localPath) return parseLocalFilePath(attachment.localPath)
  if (attachment.ref) {
    return isRemoteMedia(attachment.ref) ? attachment.ref : parseLocalFilePath(attachment.ref)
  }
  if (attachment.url) return parseLocalFilePath(attachment.url)
  return null
}

export function isPreviewable(attachment: AttachmentInfo): boolean {
  if (!isImageMime(attachment.mimeType) && fileKindOf(attachment) !== 'image') return false
  return Boolean(attachment.url) || Boolean(localPathOf(attachment))
}

export function toPreviewImage(attachment: AttachmentInfo): PreviewImage | null {
  if (!isImageMime(attachment.mimeType) && fileKindOf(attachment) !== 'image') return null
  if (!attachment.url) return null
  const localPath = localPathOf(attachment)
  const openUrl = attachment.url && isHttpUrl(attachment.url) && !localPath ? attachment.url : null
  return {
    src: attachment.url,
    name: attachment.name,
    size: attachment.size,
    mimeType: attachment.mimeType,
    alt: attachment.alt?.trim() || attachment.name,
    localPath,
    openUrl,
  }
}

export function fileToAttachment(
  file: File,
  previewUrl: string | null,
  localPath?: string | null,
): AttachmentInfo {
  return {
    name: nfc(file.name),
    mimeType: mimeTypeOfFile(file),
    size: file.size,
    ...(previewUrl ? { url: previewUrl } : {}),
    ...(localPath ? { localPath } : {}),
  }
}

export type UploadState =
  | { kind: 'uploading'; sent: number; total: number }
  | { kind: 'ready'; attachment: Attachment }
  | { kind: 'failed'; error: string }

export type PendingFile = {
  id: string
  file: File
  previewUrl: string | null
  localPath: string | null
  upload: UploadState
}

export type UploadedFile = { file: File; attachment: Attachment }

export function uploadPercent(state: Extract<UploadState, { kind: 'uploading' }>): number {
  if (state.total <= 0) return 0
  return Math.min(100, Math.floor((state.sent / state.total) * 100))
}

export function attachLimitOf(localPath: string | null): number {
  return localPath ? ATTACHMENT_MAX_BYTES : PASTE_MAX_BYTES
}

export async function uploadSourceOf(
  pending: Pick<PendingFile, 'file' | 'localPath'>,
): Promise<UploadSource> {
  const mimeType = mimeTypeOfFile(pending.file)
  if (pending.localPath) return { kind: 'path', path: pending.localPath, mimeType }
  const data = new Uint8Array(await pending.file.arrayBuffer())
  return { kind: 'bytes', name: nfc(pending.file.name), mimeType, data }
}

export function electronFilePath(file: File): string | null {
  const api =
    typeof window !== 'undefined' ? window.classify?.localFiles?.pathForFile?.(file) : undefined
  if (api) return parseLocalFilePath(api)
  const path = (file as File & { path?: string }).path
  return typeof path === 'string' && path.length > 0 ? parseLocalFilePath(path) : null
}

export function toPendingFile(
  file: File,
  localPath: string | null = electronFilePath(file),
  id: string = crypto.randomUUID(),
): PendingFile {
  return {
    id,
    file,
    previewUrl: isImageFile(file) ? URL.createObjectURL(file) : null,
    localPath,
    upload: { kind: 'uploading', sent: 0, total: file.size },
  }
}

export function revokePending(pending: PendingFile): void {
  if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl)
}

type ImageFit = 'contain' | 'cover'

export const THUMB_DISPLAY_EDGE = { sm: 56, md: 72 } as const

const MESSAGE_IMAGE_DISPLAY_EDGE = 200

export const THUMB_COVER_SOURCE_FACTOR = 3

export function thumbSourceEdge(displayEdge: number, pixelRatio?: number): number {
  const raw = pixelRatio ?? (typeof window === 'undefined' ? 1 : window.devicePixelRatio)
  const ratio = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1
  return Math.min(PREVIEW_MAX_EDGE, Math.ceil(displayEdge * 2 * Math.max(1, ratio)))
}

export function messageImageEdge(pixelRatio?: number): number {
  return Math.min(MESSAGE_IMAGE_MAX_EDGE, thumbSourceEdge(MESSAGE_IMAGE_DISPLAY_EDGE, pixelRatio))
}

export function scaledSize(
  width: number,
  height: number,
  edge: number,
  fit: ImageFit,
): { width: number; height: number } | null {
  if (width <= 0 || height <= 0) return null
  const reference = fit === 'cover' ? Math.min(width, height) : Math.max(width, height)
  if (reference <= edge) return null
  const scale = Math.min(edge / reference, PREVIEW_MAX_EDGE / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export async function downscaleImageUrl(
  src: string,
  edge: number = THUMB_MAX_EDGE,
  fit: ImageFit = 'contain',
): Promise<string> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return src

  try {
    const response = await fetch(src)
    const blob = await response.blob()
    const bitmap = await createImageBitmap(blob)
    let resized: ImageBitmap | null = null
    try {
      const size = scaledSize(bitmap.width, bitmap.height, edge, fit)
      if (!size) return src

      resized = await createImageBitmap(bitmap, {
        resizeWidth: size.width,
        resizeHeight: size.height,
        resizeQuality: 'high',
      })
      const canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      const context = canvas.getContext('2d')
      if (!context) return src
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      context.drawImage(resized, 0, 0, size.width, size.height)

      const type =
        blob.type.startsWith('image/') && blob.type !== 'image/svg+xml' ? blob.type : 'image/png'
      const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92))
      if (!out) return src
      return URL.createObjectURL(out)
    } finally {
      bitmap.close()
      resized?.close()
    }
  } catch {
    return src
  }
}

export function filePreviewTargetOf(attachment: AttachmentInfo): FilePreviewTarget | null {
  const mediaId = parseServerMediaRef(localPathOf(attachment))
  if (!mediaId) return null
  return {
    mediaId,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
  }
}
