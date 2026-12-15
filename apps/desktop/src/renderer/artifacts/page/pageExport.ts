import * as Y from 'yjs'
import { pageMarkdown, type PageFile } from '../../../../../server/src/documents/import/page-file'
import { writeClipboardText } from '../../clipboard'
import { yToJson } from '../collections/yjson'
import { getDocumentsApi } from '../client'
import { setDocumentAlert } from '../commands'
import { releaseDocument, retainDocument } from '../documents'
import { t } from '../../i18n'

export type PageExportMode = 'save' | 'copy'

type Chord = {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export function isSaveChord(event: Chord): boolean {
  if (event.altKey || event.shiftKey) return false
  if (!event.metaKey && !event.ctrlKey) return false
  return event.key === 's' || event.key === 'S'
}

function pageFromDoc(doc: Y.Doc): PageFile {
  const props: Record<string, unknown> = {}
  doc.getMap('props').forEach((value: unknown, key: string) => {
    props[key] = yToJson(value)
  })
  return {
    title: doc.getText('title').toString(),
    body: doc.getText('body').toString(),
    props,
  }
}

export async function exportOpenPage(documentId: string, mode: PageExportMode): Promise<boolean> {
  const api = getDocumentsApi()
  const handle = await retainDocument(documentId, api)
  if (!handle) return false
  try {
    const file = await pageMarkdown(pageFromDoc(handle.doc))
    if (mode === 'copy') {
      await writeClipboardText(file.markdown)
      return true
    }
    return await api.exportMarkdown(file.fileName, file.markdown)
  } catch (error) {
    setDocumentAlert(error instanceof Error ? error.message : t('artifacts.exportFailed'))
    return false
  } finally {
    releaseDocument(documentId)
  }
}
