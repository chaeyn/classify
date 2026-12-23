import type { ArtifactBytesResult, ArtifactDocTextResult } from '../../../shared/artifacts'
import { serverMediaRef } from '../../../shared/local-files'
import { openFile } from '../../assistant/openFile'
import { showToast } from '../../assistant/toasts'
import { t } from '../../i18n'
import { documentsAreFake } from '../client'
import { fixtureBytes, fixtureDocText } from './fixtures'

export async function readFileBytes(
  mediaId: string,
  maxBytes: number,
): Promise<ArtifactBytesResult> {
  if (documentsAreFake()) return fixtureBytes(mediaId)
  const api = window.classify?.artifacts
  if (!api?.readBytes) return { ok: false, error: t('composer.appUnavailable') }
  try {
    return await api.readBytes(mediaId, maxBytes)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function readDocText(mediaId: string): Promise<ArtifactDocTextResult> {
  if (documentsAreFake()) return fixtureDocText(mediaId)
  const api = window.classify?.artifacts
  if (!api?.readDocText) return { ok: false, error: t('composer.appUnavailable') }
  try {
    return await api.readDocText(mediaId)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function openInDefaultApp(mediaId: string, name: string): void {
  if (documentsAreFake()) return
  void openFile(serverMediaRef(mediaId), name)
}

export async function saveFileAs(mediaId: string, name: string): Promise<void> {
  if (documentsAreFake()) return
  const files = window.classify?.localFiles
  if (!files) return
  const result = await files.save(serverMediaRef(mediaId), name)
  if (!result.ok) showToast(result.error, undefined, { tone: 'error' })
}
