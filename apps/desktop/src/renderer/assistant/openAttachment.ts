import type { AttachmentInfo } from '../../shared/assistant'
import {
  ARTIFACT_MARKDOWN_PATH,
  ARTIFACT_PAGE_PATH,
  ARTIFACT_SVG_PATH,
  artifactKindOf,
  artifactUrl,
  isArtifactFile,
  type ArtifactKind,
} from '../../shared/artifacts'
import { isHttpUrl } from '../../shared/browser'
import { parseServerMediaRef } from '../../shared/local-files'
import { openDocumentTab, openFilePreview } from '../artifacts/commands'
import { openArtifactVersion } from '../workspace/workspaceStore'
import { filePreviewTargetOf, localPathOf } from './attachmentModel'
import { openFile } from './openFile'

const ARTIFACT_PATHS: Record<ArtifactKind, string> = {
  html: ARTIFACT_PAGE_PATH,
  markdown: ARTIFACT_MARKDOWN_PATH,
  svg: ARTIFACT_SVG_PATH,
}

export async function openAttachment(
  attachment: AttachmentInfo,
  { artifacts = false }: { artifacts?: boolean } = {},
): Promise<void> {
  if (artifacts) {
    if (attachment.document) {
      openDocumentTab(attachment.document)
      return
    }
    const mediaId = isArtifactFile(attachment) ? parseServerMediaRef(attachment.ref) : null
    if (mediaId) {
      const name = attachment.name.replace(/\.(?:html?|md|markdown|svg)$/i, '') || attachment.name
      openArtifactVersion(
        artifactUrl(mediaId, ARTIFACT_PATHS[artifactKindOf(attachment) ?? 'html']),
        [],
        {
          name,
        },
      )
      return
    }
  }
  const target = filePreviewTargetOf(attachment)
  if (target) {
    openFilePreview(target)
    return
  }
  const localPath = localPathOf(attachment)
  if (localPath && window.classify?.localFiles) {
    await openFile(localPath, attachment.name)
    return
  }
  if (attachment.url && isHttpUrl(attachment.url) && window.classify?.browser) {
    await window.classify.browser.openExternal(attachment.url)
  }
}
