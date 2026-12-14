import { isArtifactUrl } from '../../shared/artifacts'
import { desktopPaneTitle, isDesktopRef } from '../../shared/linux-desktop'
import { artifactPaneBranch, documentIdFromRef, fileUrlFromRef } from '../../shared/artifact-ref'
import { filePreviewTargetFromRef } from '../../shared/file-preview'
import { notesPaneTitle } from '../notes/title'
import { parseSessionKey, runName, type RunsListing } from '../../shared/runs'
import { artifactPaneTitle } from './artifactTabNames'
import type { IconName } from '../assistant/icons'
import { documentTabTitle } from '../artifacts/catalog'
import type { PaneKind, PaneNode } from './splitTree'
import { t, type MessageKey } from '../i18n'
import { workerPaneTitle } from './workerPaneTitles'

const KIND_LABEL: Record<PaneKind, MessageKey> = {
  chat: 'workspace.kind.chat',
  terminal: 'workspace.kind.terminal',
  run: 'workspace.kind.run',
  browser: 'workspace.kind.browser',
  new: 'workspace.kind.new',
  artifact: 'workspace.kind.artifact',
  worker: 'workspace.kind.worker',
  subagent: 'workspace.kind.subagent',
}

function paneKindLabel(kind: PaneKind): string {
  return t(KIND_LABEL[kind])
}

export function paneAccessibleName(
  kind: PaneKind,
  title: string,
  location?: string | null,
): string {
  const base = `${paneKindLabel(kind)}: ${title}`
  if ((kind === 'terminal' || kind === 'run') && location) {
    return `${base}, ${location}`
  }
  return base
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null
  } catch {
    return null
  }
}

export function paneTabTitle(pane: PaneNode, listing: RunsListing | null = null): string {
  if (pane.kind === 'worker' || pane.kind === 'subagent') {
    return workerPaneTitle(pane.id) ?? paneKindLabel(pane.kind)
  }
  if (pane.kind === 'browser') {
    if (isDesktopRef(pane.ref)) return desktopPaneTitle(pane.ref)
    if (pane.ref && isArtifactUrl(pane.ref)) return artifactPaneTitle(pane)
    return (pane.ref && hostOf(pane.ref)) || t('workspace.newTab')
  }
  if (pane.kind === 'new') return t('workspace.newTab')
  if (pane.kind === 'artifact' && pane.ref === 'list') return t('workspace.artifacts')
  if (pane.kind === 'artifact' && fileUrlFromRef(pane.ref)) return artifactPaneTitle(pane)
  if (artifactPaneBranch(pane) === 'notes') return notesPaneTitle(pane.ref)
  const previewed = filePreviewTargetFromRef(pane.ref)
  if (pane.kind === 'artifact' && previewed) return previewed.name
  if (pane.kind === 'artifact') return documentTabTitle(documentIdFromRef(pane.ref))
  if (pane.kind === 'terminal' || pane.kind === 'run') {
    const ref = parseSessionKey(pane.ref)
    if (!ref) return paneKindLabel(pane.kind)
    if (pane.kind === 'terminal') {
      return listing?.terminals.find((terminal) => terminal.key === pane.ref)?.name ?? ref.id
    }
    return listing?.runs.find((run) => run.key === pane.ref)?.name ?? runName(ref.id)
  }
  return paneKindLabel(pane.kind)
}

export function tabElementId(paneId: string): string {
  return `workspace-tab-${paneId}`
}

export function tabPanelId(paneId: string): string {
  return `workspace-tabpanel-${paneId}`
}

export const KIND_ICON: Record<PaneKind, IconName> = {
  chat: 'chat',
  terminal: 'terminal',
  run: 'terminal',
  browser: 'globe',
  new: 'plus',
  artifact: 'fileText',
  worker: 'subagents',
  subagent: 'subagents',
}
