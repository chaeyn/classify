import type { AttachmentInfo } from '../../shared/assistant'
import { isHttpUrl } from '../../shared/browser'
import { writeClipboardImage, writeClipboardText } from '../clipboard'
import { t } from '../i18n'
import { openFile } from './openFile'
import { localPathOf, type PreviewImage } from './attachmentModel'

type ImageCopyResult = 'image' | 'link'

async function bytesOf(src: string): Promise<Uint8Array> {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

async function pngBytesOf(src: string): Promise<Uint8Array> {
  const element = new Image()
  if (isHttpUrl(src)) element.crossOrigin = 'anonymous'
  element.src = src
  await element.decode()
  const canvas = document.createElement('canvas')
  canvas.width = element.naturalWidth
  canvas.height = element.naturalHeight
  const context = canvas.getContext('2d')
  if (!context || !canvas.width || !canvas.height) throw new Error('Cannot draw image')
  context.drawImage(element, 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Cannot encode image')
  return new Uint8Array(await blob.arrayBuffer())
}

export async function copyImageToClipboard(image: PreviewImage): Promise<ImageCopyResult> {
  if (image.localPath) {
    try {
      await writeClipboardImage({ path: image.localPath })
      return 'image'
    } catch {} // oxlint-disable-line no-empty
  }
  const remote = isHttpUrl(image.src)
  if (!remote && image.src) {
    try {
      await writeClipboardImage({ bytes: await bytesOf(image.src) })
      return 'image'
    } catch {} // oxlint-disable-line no-empty
  }
  if (image.src) {
    try {
      await writeClipboardImage({ bytes: await pngBytesOf(image.src) })
      return 'image'
    } catch {
      if (!remote) throw new Error(t('composer.image.copyFailed'))
    }
  }
  const link = image.openUrl ?? (remote ? image.src : null)
  if (!link) throw new Error(t('composer.image.copyFailed'))
  await writeClipboardText(link)
  return 'link'
}

export function saveImageAs(image: PreviewImage): void {
  if (image.localPath && window.classify?.localFiles?.save) {
    void window.classify.localFiles.save(image.localPath, image.name)
    return
  }
  const anchor = document.createElement('a')
  anchor.href = image.src
  anchor.download = image.name || 'image'
  anchor.rel = 'noreferrer'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

type ImageOpenTarget = { kind: 'local'; path: string } | { kind: 'http'; url: string } | null

export function imageOpenTarget(attachment: AttachmentInfo): ImageOpenTarget {
  const localPath = localPathOf(attachment)
  if (localPath) return { kind: 'local', path: localPath }
  if (attachment.url && isHttpUrl(attachment.url)) return { kind: 'http', url: attachment.url }
  return null
}

export function previewOpenTarget(image: PreviewImage): ImageOpenTarget {
  if (image.localPath) return { kind: 'local', path: image.localPath }
  if (image.openUrl) return { kind: 'http', url: image.openUrl }
  return null
}

export async function openImageTarget(target: ImageOpenTarget, name?: string): Promise<void> {
  if (!target) return
  if (target.kind === 'local' && window.classify?.localFiles) {
    await openFile(target.path, name)
    return
  }
  if (target.kind === 'http' && window.classify?.browser) {
    await window.classify.browser.openExternal(target.url)
  }
}

export async function revealLocalImage(
  path: string | null | undefined,
  name?: string,
): Promise<void> {
  if (!path || !window.classify?.localFiles) return
  await window.classify.localFiles.reveal(path, name)
}
