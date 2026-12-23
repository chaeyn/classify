import { isRecord, type DocumentRecord } from '@chaeyn/classify-protocol'
import * as Tabs from '@radix-ui/react-tabs'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type UIEvent,
} from 'react'
import type * as Y from 'yjs'
import { nextPosition } from '../../../shared/document-tree'
import { listDocuments, publishDocumentTitle, useDocumentsSnapshot } from '../catalog'
import { titleFieldText } from '../titleField'
import { useYText } from '../useYText'
import { getDocumentsApi } from '../client'
import { newDocumentId, openDocumentTab, setDocumentAlert, useDocumentAlert } from '../commands'
import { releaseDocument, retainDocument, type DocumentHandle } from '../documents'
import { CachedPropertyCell } from './cells'
import {
  addOption,
  addProperty,
  addView,
  asRecord,
  draggingRow,
  removeProperty,
  setDragging,
  setRowProperty,
  setViewFilters,
  setViewProperties,
  setViewSorts,
} from './edit'
import { AddViewForm, ColumnEditor, FilterEditor, SchemaEditor, SortEditor } from './editors'
import {
  ROW_HEIGHT,
  boardColumns,
  displayText,
  freshId,
  parseSchema,
  parseViews,
  propsFromFilters,
  queryRows,
  visibleProperties,
  visibleRange,
  type CollectionRow,
  type PropertyDef,
  type PropertyType,
  type ViewDef,
} from './model'
import { readArray, readMap } from './yjson'
import { useT } from '../../i18n'
import './collections.css'

type Panel = 'filter' | 'sort' | 'columns' | 'schema' | 'view'

export function CollectionView({ documentId }: { documentId: string }) {
  const t = useT()
  const api = getDocumentsApi()
  const [handle, setHandle] = useState<DocumentHandle | null>(null)
  useEffect(() => {
    let cancelled = false
    void retainDocument(documentId, api).then((next) => {
      if (!cancelled) setHandle(next)
    })
    return () => {
      cancelled = true
      setHandle(null)
      releaseDocument(documentId)
    }
  }, [api, documentId])
  if (!handle) return <p className="documents-empty">{t('artifacts.editor.opening')}</p>
  return <CollectionBody documentId={documentId} handle={handle} />
}

function CollectionBody({ documentId, handle }: { documentId: string; handle: DocumentHandle }) {
  const t = useT()
  const snapshot = useDocumentsSnapshot()
  const alert = useDocumentAlert()
  const record = snapshot.documents.find((document) => document.id === documentId) ?? null
  const text = useCollectionSnapshot(handle.doc)
  const parsed = JSON.parse(text) as {
    schema: unknown
    views: unknown
    hasSchema: boolean
    hasViews: boolean
  }
  const properties = parsed.hasSchema ? parseSchema(parsed.schema) : parseSchema(record?.schema)
  const views = parsed.hasViews ? parseViews(parsed.views) : parseViews(record?.views)
  const [chosen, setChosen] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [adding, setAdding] = useState(false)
  const active = views.find((view) => view.id === chosen) ?? views[0] ?? null
  const rows = queryRows(childRows(snapshot.documents, documentId), properties, active)
  const columns = active ? visibleProperties(properties, active) : properties
  const schemaRecord = parsed.hasSchema ? asRecord(parsed.schema) : asRecord(record?.schema)
  const toggle = (next: Panel) => setPanel((current) => (current === next ? null : next))
  const commitRow = (rowId: string, key: string, value: unknown) => {
    void editRow(rowId, key, value)
  }
  const createRow = () => {
    if (!active || adding) return
    setAdding(true)
    void createFilteredRow(documentId, properties, active).finally(() => setAdding(false))
  }
  return (
    <div className="collection-view" data-view={active?.type ?? 'empty'}>
      <p className="collection-kind">{t('artifacts.collection')}</p>
      <TitleField documentId={documentId} doc={handle.doc} />
      {alert ? (
        <p className="documents-alert" role="alert">
          {alert}
        </p>
      ) : null}
      <div className="collection-toolbar">
        {active ? (
          <Tabs.Root value={active.id} onValueChange={setChosen}>
            <Tabs.List className="collection-tabs" aria-label={t('artifacts.collection.views')}>
              {views.map((view) => (
                <Tabs.Trigger key={view.id} className="collection-tab" value={view.id}>
                  {view.name}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs.Root>
        ) : null}
        <button type="button" aria-expanded={panel === 'view'} onClick={() => toggle('view')}>
          {t('artifacts.collection.addView')}
        </button>
        <button type="button" onClick={createRow} disabled={!active || adding}>
          {t('artifacts.collection.new')}
        </button>
        <button type="button" aria-expanded={panel === 'filter'} onClick={() => toggle('filter')}>
          {t('artifacts.collection.filter')}
        </button>
        <button type="button" aria-expanded={panel === 'sort'} onClick={() => toggle('sort')}>
          {t('artifacts.collection.sort')}
        </button>
        <button type="button" aria-expanded={panel === 'columns'} onClick={() => toggle('columns')}>
          {t('artifacts.collection.columns')}
        </button>
        <button type="button" aria-expanded={panel === 'schema'} onClick={() => toggle('schema')}>
          {t('artifacts.collection.schema')}
        </button>
      </div>
      {panel === 'view' ? (
        <AddViewForm
          properties={properties}
          onAdd={(view) => {
            addView(handle.doc, view, views)
            setChosen(view.id)
            setPanel(null)
          }}
        />
      ) : null}
      {panel === 'filter' && active ? (
        <FilterEditor
          properties={properties}
          filters={active.filters}
          onChange={(filters) => setViewFilters(handle.doc, active.id, filters, views)}
        />
      ) : null}
      {panel === 'sort' && active ? (
        <SortEditor
          properties={properties}
          sorts={active.sorts}
          onChange={(sorts) => setViewSorts(handle.doc, active.id, sorts, views)}
        />
      ) : null}
      {panel === 'columns' && active ? (
        <ColumnEditor
          properties={properties}
          selected={active.properties}
          onChange={(next) => setViewProperties(handle.doc, active.id, next, views)}
        />
      ) : null}
      {panel === 'schema' ? (
        <SchemaEditor
          properties={properties}
          onAdd={(name, type) =>
            addSchemaProperty(handle.doc, properties, schemaRecord, name, type)
          }
          onRemove={(id) => removeProperty(handle.doc, id, schemaRecord)}
          onAddOption={(propertyId, name) =>
            addSchemaOption(handle.doc, properties, schemaRecord, propertyId, name)
          }
        />
      ) : null}
      {!active ? <p className="documents-empty">{t('artifacts.collection.noViews')}</p> : null}
      {active && rows.length === 0 ? (
        <p className="documents-empty">{t('artifacts.collection.noRows')}</p>
      ) : null}
      {active?.type === 'table' ? (
        <TableView rows={rows} properties={columns} onCommit={commitRow} onOpen={openDocumentTab} />
      ) : null}
      {active?.type === 'board' ? (
        <BoardView
          rows={rows}
          properties={columns}
          group={properties.find((property) => property.id === active.group) ?? null}
          onCommit={commitRow}
          onOpen={openDocumentTab}
        />
      ) : null}
      {active?.type === 'list' ? (
        <ListView rows={rows} properties={columns} onOpen={openDocumentTab} />
      ) : null}
    </div>
  )
}

function TitleField({ documentId, doc }: { documentId: string; doc: Y.Doc }) {
  const t = useT()
  const title = doc.getText('title')
  const value = useYText(title)
  useEffect(() => {
    publishDocumentTitle(documentId, value)
  }, [documentId, value])
  return (
    <input
      className="documents-title"
      aria-label={t('artifacts.editor.title')}
      value={value}
      placeholder={t('artifacts.untitled')}
      onChange={(event) => replaceText(doc, title, titleFieldText(event.target.value))}
    />
  )
}

function TableView({
  rows,
  properties,
  onCommit,
  onOpen,
}: {
  rows: readonly CollectionRow[]
  properties: readonly PropertyDef[]
  onCommit: (rowId: string, key: string, value: unknown) => void
  onOpen: (id: string) => void
}) {
  const t = useT()
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(800)
  const observer = useRef<ResizeObserver | null>(null)
  const bind = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      const height = node.clientHeight
      if (height > 0) setViewport((current) => (current === height ? current : height))
    })
    watch.observe(node)
    observer.current = watch
  }, [])
  const range = visibleRange(scrollTop, viewport, rows.length)
  const template = `minmax(8rem, 1.4fr) repeat(${properties.length}, minmax(6.5rem, 1fr))`
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget
    setScrollTop(node.scrollTop)
    if (node.clientHeight > 0) setViewport(node.clientHeight)
  }
  return (
    <div className="collection-table" role="table" aria-label={t('artifacts.collection.table')}>
      <div
        className="collection-scroll"
        data-testid="collection-scroll"
        ref={bind}
        onScroll={onScroll}
      >
        <div className="collection-head" role="row" style={{ gridTemplateColumns: template }}>
          <div role="columnheader">{t('artifacts.editor.title')}</div>
          {properties.map((property) => (
            <div key={property.id} role="columnheader">
              {property.name}
            </div>
          ))}
        </div>
        <div style={{ height: rows.length * ROW_HEIGHT }} data-ui-audit-ignore="">
          <div style={{ transform: `translateY(${range.start * ROW_HEIGHT}px)` }}>
            {rows.slice(range.start, range.end).map((row) => (
              <div
                key={row.id}
                role="row"
                className="collection-line"
                data-row={row.id}
                style={{ gridTemplateColumns: template, height: ROW_HEIGHT }}
              >
                <div role="cell">
                  <button type="button" className="collection-open" onClick={() => onOpen(row.id)}>
                    {row.title.trim() || t('artifacts.untitled')}
                  </button>
                </div>
                {properties.map((property) => (
                  <div key={property.id} role="cell" className="collection-cell">
                    <CachedPropertyCell
                      property={property}
                      label={t('artifacts.collection.cellLabel', {
                        property: property.name,
                        title: row.title.trim() || t('artifacts.untitled'),
                      })}
                      value={cellValue(property, row)}
                      updated={row.updated}
                      onCommit={(next) => onCommit(row.id, property.id, next)}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function BoardView({
  rows,
  properties,
  group,
  onCommit,
  onOpen,
}: {
  rows: readonly CollectionRow[]
  properties: readonly PropertyDef[]
  group: PropertyDef | null
  onCommit: (rowId: string, key: string, value: unknown) => void
  onOpen: (id: string) => void
}) {
  const t = useT()
  if (!group || group.type !== 'select') {
    return <p className="documents-empty">{t('artifacts.collection.boardNeedsSelect')}</p>
  }
  const columns = boardColumns(group, rows)
  const drop = (event: DragEvent<HTMLElement>, value: string | null) => {
    event.preventDefault()
    const carried = event.dataTransfer?.getData('text/plain') ?? ''
    const id = draggingRow() || (carried.length > 0 ? carried : null)
    setDragging(null)
    if (!id) return
    onCommit(id, group.id, value === null ? undefined : value)
  }
  return (
    <div className="collection-board">
      {columns.map((column) => (
        <section
          key={column.id}
          className="collection-column"
          data-column={column.id}
          aria-label={column.name}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => drop(event, column.value)}
        >
          <h3>{column.name}</h3>
          {column.rows.map((row) => (
            <article
              key={row.id}
              className="collection-card"
              draggable
              data-row={row.id}
              onDragStart={(event) => startDrag(event, row.id)}
              onDragEnd={() => setDragging(null)}
            >
              <button type="button" className="collection-open" onClick={() => onOpen(row.id)}>
                {row.title.trim() || t('artifacts.untitled')}
              </button>
              {properties.map((property) => {
                const text = displayText(property, cellValue(property, row), row.updated)
                if (text === '') return null
                return (
                  <span key={property.id} className="collection-card-meta">
                    {property.name}: {text}
                  </span>
                )
              })}
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}

function ListView({
  rows,
  properties,
  onOpen,
}: {
  rows: readonly CollectionRow[]
  properties: readonly PropertyDef[]
  onOpen: (id: string) => void
}) {
  const t = useT()
  return (
    <ul className="collection-list">
      {rows.map((row) => (
        <li key={row.id} className="collection-list-row">
          <button type="button" className="collection-open" onClick={() => onOpen(row.id)}>
            {row.title.trim() || t('artifacts.untitled')}
          </button>
          {properties.map((property) => {
            const text = displayText(property, cellValue(property, row), row.updated)
            if (text === '') return null
            return (
              <span key={property.id} className="collection-card-meta">
                {property.name}: {text}
              </span>
            )
          })}
        </li>
      ))}
    </ul>
  )
}

function useCollectionSnapshot(doc: Y.Doc): string {
  return useSyncExternalStore(
    (listener) => {
      doc.on('update', listener)
      return () => doc.off('update', listener)
    },
    () => collectionSnapshot(doc),
    () => collectionSnapshot(doc),
  )
}

function collectionSnapshot(doc: Y.Doc): string {
  return JSON.stringify({
    schema: readMap(doc, 'schema'),
    views: readArray(doc, 'views'),
    hasSchema: doc.share.has('schema'),
    hasViews: doc.share.has('views'),
  })
}

function replaceText(doc: Y.Doc, text: Y.Text, next: string): void {
  const current = text.toString()
  if (next === current) return
  doc.transact(() => {
    text.delete(0, current.length)
    text.insert(0, next)
  })
}

function childRows(documents: readonly DocumentRecord[], parentId: string): CollectionRow[] {
  return documents
    .filter(
      (document) =>
        document.parent === parentId && document.trashedAt === null && document.kind === 'page',
    )
    .map((document) => ({
      id: document.id,
      title: document.title,
      position: document.position,
      props: document.props,
      updated: document.updated,
    }))
}

function cellValue(property: PropertyDef, row: CollectionRow): unknown {
  if (property.type === 'updated') return row.updated
  if (!isRecord(row.props) || !Object.hasOwn(row.props, property.id)) return undefined
  return row.props[property.id]
}

function startDrag(event: DragEvent<HTMLElement>, id: string): void {
  setDragging(id)
  const data = event.dataTransfer
  if (!data) return
  data.setData('text/plain', id)
  data.effectAllowed = 'move'
}

async function editRow(rowId: string, key: string, value: unknown): Promise<void> {
  const api = getDocumentsApi()
  const handle = await retainDocument(rowId, api)
  if (!handle) return
  setRowProperty(handle.doc, key, value)
  releaseDocument(rowId)
}

async function createFilteredRow(
  parentId: string,
  properties: readonly PropertyDef[],
  view: ViewDef,
): Promise<void> {
  const props = propsFromFilters(properties, view.filters)
  const result = await getDocumentsApi().create({
    id: newDocumentId(),
    kind: 'page',
    parent: parentId,
    position: nextPosition(listDocuments(), parentId),
    key: crypto.randomUUID(),
    title: '',
    ...(Object.keys(props).length > 0 ? { props } : {}),
  })
  setDocumentAlert(result.ok ? null : result.message)
}

function addSchemaProperty(
  doc: Y.Doc,
  properties: readonly PropertyDef[],
  existing: Record<string, unknown> | null,
  name: string,
  type: PropertyType,
): void {
  const id = freshId(
    name,
    properties.map((property) => property.id),
  )
  const definition: Record<string, unknown> = { type, name: name.trim() }
  if (type === 'select' || type === 'multi_select') definition.options = []
  if (type === 'snapshot') definition.origin = 'snapshot'
  addProperty(doc, id, definition, existing)
}

function addSchemaOption(
  doc: Y.Doc,
  properties: readonly PropertyDef[],
  existing: Record<string, unknown> | null,
  propertyId: string,
  name: string,
): void {
  const property = properties.find((item) => item.id === propertyId)
  const taken = property?.options.map((option) => option.id) ?? []
  addOption(
    doc,
    propertyId,
    { id: freshId(name, taken), name: name.trim(), color: 'gray' },
    existing,
  )
}
