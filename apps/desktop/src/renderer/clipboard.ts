import type { ClipboardImageSource } from '../shared/clipboard'
import { t } from './i18n'

export async function writeClipboardText(text: string): Promise<void> {
  const api = typeof window !== 'undefined' ? window.classify?.clipboard : undefined
  if (!api) throw new Error(t('workspace.clipboardUnavailable'))
  await api.writeText(text)
}

export async function readClipboardText(): Promise<string> {
  const api = typeof window !== 'undefined' ? window.classify?.clipboard : undefined
  if (!api) throw new Error(t('workspace.clipboardUnavailable'))
  return api.readText()
}

export async function writeClipboardImage(source: ClipboardImageSource): Promise<void> {
  const api = typeof window !== 'undefined' ? window.classify?.clipboard : undefined
  if (!api?.writeImage) throw new Error(t('workspace.clipboardUnavailable'))
  await api.writeImage(source)
}
