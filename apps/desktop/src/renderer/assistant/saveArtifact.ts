import { serverMediaRef } from '../../shared/local-files'
import { t } from '../i18n'

const NAME_MAX = 80

export function artifactZipName(title: string): string {
  const cleaned = cleanFileName(title)
  return `${cleaned || 'page'}.zip`
}

function cleanFileName(title: string): string {
  let out = ''
  for (let index = 0; index < title.length && out.length < NAME_MAX; index += 1) {
    const code = title.charCodeAt(index)
    const char = title[index] ?? ''
    if (code <= 0x1f || code === 0x7f || '\\/:*?"<>|'.includes(char)) continue
    out += char
  }
  return out.trim()
}

export async function saveArtifactDownload(
  mediaId: string,
  fileName: string,
  zipName: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const folder = await window.classify?.artifacts.saveFolder?.(mediaId, zipName)
  if (folder?.ok) return { ok: true }
  if (folder && !folder.ok && 'error' in folder) return { ok: false, error: folder.error }
  const saved = await window.classify?.localFiles?.save(serverMediaRef(mediaId), fileName)
  if (!saved) return { ok: false, error: t('composer.appUnavailable') }
  if (!saved.ok) return { ok: false, error: saved.error }
  return { ok: true }
}
