import { useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type { DocumentRecord } from '@chaeyn/classify-protocol'
import { Icon } from '../assistant/icons'
import {
  inboxDocument,
  documentTree,
  recentDocuments,
  trashedDocuments,
  type DocumentTreeNode,
} from '../../shared/document-tree'
import { nfc } from '../../shared/nfc'
import type { ListedArtifact } from '../../shared/artifactList'
import { useDocumentsSnapshot } from './catalog'
import { openListedArtifact } from './openArtifact'
import { useArtifactListSupport, useArtifactPaletteItems } from './useArtifactList'
import { QuarantineList } from './status/QuarantineList'
import { useDocumentSearch } from './search/query'
import { SearchResults } from './search/results'
import {
  DOCUMENT_DRAG,
  openDocumentTab,
  placeDocument,
  restoreDocument,
  trashDocument,
  useDocumentAlert,
} from './commands'
import { useT } from '../i18n'
import './artifacts.css'

export function ArtifactsHome() {
  const t = useT()
  const snapshot = useDocumentsSnapshot()
  const alert = useDocumentAlert()
  const [query, setQuery] = useState('')
  const search = useDocumentSearch(query)
  const documents = snapshot.documents
  const needle = nfc(query.trim()).toLowerCase()
  const searching = nfc(query.trim()).length > 0
  const tree = documentTree(documents)
  const inbox = inboxDocument(documents)
  const inboxChildren = inbox ? (findNode(tree, inbox.id)?.children ?? []) : []
  const live = documents.some((document) => document.trashedAt === null)

  return (
    <div className="documents-home">
      <input
        className="documents-search"
        aria-label={t('artifacts.home.filter')}
        placeholder={t('artifacts.home.filter')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => openFirstResult(event, search)}
      />
      {alert ? (
        <p className="documents-alert" role="alert">
          {alert}
        </p>
      ) : null}
      <QuarantineList />
      {!live && !needle ? (
        <p className="documents-empty">{t('artifacts.home.noDocuments')}</p>
      ) : null}
      {searching ? (
        <SearchResults state={search} />
      ) : (
        <>
          <section
            className="documents-section documents-recent"
            aria-label={t('artifacts.home.recent')}
          >
            <h2>{t('artifacts.home.recent')}</h2>
            {recentDocuments(documents).length === 0 ? (
              <p className="documents-empty">{t('artifacts.home.nothingRecent')}</p>
            ) : null}
            <ul className="documents-list">
              {recentDocuments(documents).map((document) => (
                <li key={document.id}>
                  <button
                    type="button"
                    className="documents-open"
                    onClick={(event) => openFromClick(event, document.id)}
                  >
                    {labelOf(document) || t('artifacts.untitled')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section
            className="documents-section documents-inbox"
            aria-label={t('artifacts.home.inbox')}
          >
            <h2>{t('artifacts.home.inbox')}</h2>
            {inboxChildren.length === 0 ? (
              <p className="documents-empty">{t('artifacts.home.inboxEmpty')}</p>
            ) : null}
            <ul className="documents-list">
              {inboxChildren.map((node) => (
                <li key={node.document.id}>
                  <DocumentRow document={node.document} depth={0} />
                </li>
              ))}
            </ul>
          </section>
          <section
            className="documents-section"
            aria-label={t('artifacts.home.documents')}
            onDragOver={allowDocumentDrop}
            onDrop={(event) => dropOnto(event, null)}
          >
            <h2>{t('artifacts.home.documents')}</h2>
            {tree.length === 0 && live ? (
              <p className="documents-empty">{t('artifacts.home.noDocuments')}</p>
            ) : null}
            <TreeRows nodes={tree} depth={0} />
          </section>
        </>
      )}
      <section
        className="documents-section documents-trash"
        aria-label={t('artifacts.home.trash')}
        onDragOver={allowDocumentDrop}
        onDrop={(event) => {
          const id = droppedId(event)
          if (!id) return
          event.preventDefault()
          void trashDocument(id)
        }}
      >
        <h2>{t('artifacts.home.trash')}</h2>
        {trashedDocuments(documents).length === 0 ? (
          <p className="documents-empty">{t('artifacts.home.trashEmpty')}</p>
        ) : null}
        <ul className="documents-list">
          {trashedDocuments(documents).map((document) => (
            <li key={document.id} className="documents-row">
              <span className="documents-row-title">
                {labelOf(document) || t('artifacts.untitled')}
              </span>
              <button
                type="button"
                className="documents-restore"
                onClick={() => void restoreDocument(document.id)}
              >
                {t('artifacts.home.restore')}
              </button>
            </li>
          ))}
        </ul>
      </section>
      <FilesSection query={needle} />
    </div>
  )
}

function FilesSection({ query }: { query: string }) {
  const t = useT()
  const support = useArtifactListSupport()
  const files = useArtifactPaletteItems(support === 'yes')
  if (support !== 'yes') return null
  const shown = (files ?? []).filter(
    (entry) => query === '' || nfc(entry.name).toLowerCase().includes(query),
  )
  return (
    <section className="documents-section documents-files" aria-label={t('artifacts.home.files')}>
      <h2>{t('artifacts.home.files')}</h2>
      {files === null ? null : shown.length === 0 ? (
        <p className="documents-empty">{t('artifacts.home.noFiles')}</p>
      ) : (
        <ul className="documents-list">
          {shown.map((entry) => (
            <li key={`${entry.message}:${entry.media}`}>
              <button
                type="button"
                className="documents-open"
                onClick={() => openListedArtifact(entry, files ?? [])}
              >
                {fileLabel(entry)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function fileLabel(entry: ListedArtifact): string {
  return `${nfc(entry.name)} · ${entry.conversationTitle} · ${entry.time.slice(0, 10)}`
}

function TreeRows({ nodes, depth }: { nodes: readonly DocumentTreeNode[]; depth: number }) {
  if (nodes.length === 0) return null
  return (
    <ul className={depth === 0 ? 'documents-tree' : 'documents-list'}>
      {nodes.map((node) => (
        <li key={node.document.id}>
          <DocumentRow document={node.document} depth={depth} />
          <TreeRows nodes={node.children} depth={depth + 1} />
        </li>
      ))}
    </ul>
  )
}

function DocumentRow({ document, depth }: { document: DocumentRecord; depth: number }) {
  const t = useT()
  const snapshot = useDocumentsSnapshot()
  const waiting = snapshot.saves.some((save) => save.id === document.id && save.pending > 0)
  return (
    <div
      className="documents-row"
      style={{ paddingLeft: depth * 12 }}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DOCUMENT_DRAG, document.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={allowDocumentDrop}
      onDrop={(event) => {
        const id = droppedId(event)
        if (!id) return
        event.preventDefault()
        event.stopPropagation()
        void placeDocument(id, document.id)
      }}
    >
      <button
        type="button"
        className="documents-open"
        onClick={(event) => openFromClick(event, document.id)}
      >
        {labelOf(document) || t('artifacts.untitled')}
      </button>
      {waiting ? <span className="documents-pending">{t('artifacts.home.waiting')}</span> : null}
      <button
        type="button"
        className="documents-icon-button"
        aria-label={t('artifacts.home.moveToTrash', {
          title: labelOf(document) || t('artifacts.untitled'),
        })}
        onClick={() => void trashDocument(document.id)}
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  )
}

function openFirstResult(
  event: KeyboardEvent<HTMLInputElement>,
  search: ReturnType<typeof useDocumentSearch>,
): void {
  if (event.key !== 'Enter') return
  const hit = search.hits[0]
  if (!hit || search.status !== 'ready') return
  event.preventDefault()
  openDocumentTab(hit.id, event.metaKey || event.ctrlKey)
}

function openFromClick(event: MouseEvent, id: string): void {
  openDocumentTab(id, event.metaKey || event.ctrlKey)
}

function labelOf(document: DocumentRecord): string {
  return document.title.trim()
}

function hasDocumentDrag(transfer: DataTransfer): boolean {
  for (const type of transfer.types) {
    if (type === DOCUMENT_DRAG) return true
  }
  return false
}

function dropOnto(event: DragEvent, parent: string | null): void {
  const id = droppedId(event)
  if (!id) return
  event.preventDefault()
  void placeDocument(id, parent)
}

function allowDocumentDrop(event: DragEvent): void {
  if (!hasDocumentDrag(event.dataTransfer)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
}

function droppedId(event: DragEvent): string {
  const id = event.dataTransfer.getData(DOCUMENT_DRAG)
  return id
}

function findNode(nodes: readonly DocumentTreeNode[], id: string): DocumentTreeNode | null {
  for (const node of nodes) {
    if (node.document.id === id) return node
    const child = findNode(node.children, id)
    if (child) return child
  }
  return null
}
