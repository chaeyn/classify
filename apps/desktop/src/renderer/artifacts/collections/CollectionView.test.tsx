/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { findPaneByRef } from '../../workspace/splitTree'
import { getWorkspaceState, resetWorkspaceState } from '../../workspace/workspaceStore'
import { listDocuments, resetCatalog, startCatalog } from '../catalog'
import { setDocumentsApi } from '../client'
import { openDocumentTab } from '../commands'
import { resetDocumentDocuments } from '../documents'
import { createDocumentsMemory, type DocumentsMemory, type SeedDocument } from '../memory'
import { CollectionView } from './CollectionView'
import { ROW_HEIGHT } from './model'
import { yToJson } from './yjson'

const status = {
  type: 'select',
  name: 'Status',
  options: [
    { id: 'open', name: 'Open', color: 'gray' },
    { id: 'done', name: 'Done', color: 'green' },
  ],
}

const schema = {
  label: { type: 'text', name: 'Label' },
  rating: { type: 'number', name: 'Rating' },
  status,
  tags: {
    type: 'multi_select',
    name: 'Tags',
    options: [
      { id: 'a', name: 'Alpha', color: 'gray' },
      { id: 'b', name: 'Beta', color: 'gray' },
    ],
  },
  when: { type: 'date', name: 'When' },
  done: { type: 'checkbox', name: 'Done' },
  site: { type: 'url', name: 'Site' },
  mail: { type: 'email', name: 'Mail' },
  phone: { type: 'phone', name: 'Phone' },
  author: { type: 'relation', name: 'Author' },
  files: { type: 'files', name: 'Files' },
  made: { type: 'created', name: 'Made' },
  changed: { type: 'updated', name: 'Changed' },
  total: { type: 'snapshot', name: 'Total', origin: 'formula' },
}

function view(
  type: 'table' | 'board' | 'list',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'view-main',
    name: type === 'board' ? 'Board' : type === 'list' ? 'List' : 'Table',
    type,
    ...(type === 'board' ? { group: 'status' } : {}),
    ...extra,
  }
}

function mount(api: DocumentsMemory, documents: readonly SeedDocument[]): void {
  setDocumentsApi(api)
  api.seed(documents)
  startCatalog(api)
}

function collection(documents: readonly SeedDocument[]): DocumentsMemory {
  const api = createDocumentsMemory()
  mount(api, documents)
  return api
}

async function storedProps(api: DocumentsMemory, id: string): Promise<unknown> {
  const bytes = await api.state(id)
  const doc = new Y.Doc()
  if (bytes && bytes.byteLength > 0) Y.applyUpdate(doc, bytes)
  const props = doc.share.has('props') ? yToJson(doc.getMap('props')) : null
  doc.destroy()
  return props
}

afterEach(() => {
  cleanup()
  setDocumentsApi(null)
  resetCatalog()
  resetDocumentDocuments()
  resetWorkspaceState()
})

describe('CollectionView', () => {
  it('focuses the artifact pane when the collection is opened again', () => {
    resetWorkspaceState()
    const first = openDocumentTab('collection-tasks')
    expect(openDocumentTab('collection-tasks')).toBe(first)
    expect(getWorkspaceState().focusedPaneId).toBe(first)
  })

  it('edits every property type in a table cell', async () => {
    const api = collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema,
        views: [view('table')],
      },
      {
        id: 'document-row',
        title: 'Row',
        parent: 'collection-tasks',
        props: {
          label: 'old',
          rating: 1,
          status: 'open',
          tags: ['a'],
          when: { start: '2026-01-01' },
          done: false,
          site: 'https://example.com/old',
          mail: 'old@example.com',
          phone: '1',
          author: ['document-old'],
          files: ['file-old'],
          total: { readOnly: true, origin: 'formula', value: 9 },
        },
      },
    ])
    render(<CollectionView documentId="collection-tasks" />)
    expect(await screen.findByText('Collection')).toBeTruthy()
    const label = (name: string) => screen.getByLabelText(`${name} of Row`)
    expect((label('Made') as HTMLInputElement).disabled).toBe(true)
    expect((label('Changed') as HTMLInputElement).disabled).toBe(true)
    expect((label('Total') as HTMLInputElement).value).toBe('9')
    fireEvent.change(label('Label'), { target: { value: 'fresh' } })
    fireEvent.change(label('Rating'), { target: { value: '4' } })
    fireEvent.change(label('Status'), { target: { value: 'done' } })
    fireEvent.click(screen.getByLabelText('Tags of Row Beta'))
    fireEvent.change(screen.getByLabelText('When of Row start'), {
      target: { value: '2026-02-03' },
    })
    fireEvent.click(label('Done'))
    fireEvent.change(label('Site'), { target: { value: 'https://example.com/new' } })
    fireEvent.change(label('Mail'), { target: { value: 'new@example.com' } })
    fireEvent.change(label('Phone'), { target: { value: '555' } })
    fireEvent.change(label('Author'), { target: { value: 'document-author' } })
    fireEvent.change(label('Files'), { target: { value: 'file-1' } })
    await waitFor(async () => {
      expect(await storedProps(api, 'document-row')).toMatchObject({
        label: 'fresh',
        rating: 4,
        status: 'done',
        tags: ['a', 'b'],
        when: { start: '2026-02-03' },
        done: true,
        site: 'https://example.com/new',
        mail: 'new@example.com',
        phone: '555',
        author: ['document-author'],
        files: ['file-1'],
      })
    })
  })

  it('moves a card into another group', async () => {
    const api = collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema: { status },
        views: [view('board')],
      },
      {
        id: 'document-row-open',
        title: 'Open row',
        parent: 'collection-tasks',
        props: { status: 'open' },
      },
    ])
    render(<CollectionView documentId="collection-tasks" />)
    const card = await screen.findByRole('button', { name: 'Open row' })
    fireEvent.dragStart(card.parentElement as HTMLElement)
    const done = document.querySelector('[data-column="done"]')
    expect(done).toBeTruthy()
    fireEvent.drop(done as HTMLElement)
    await waitFor(() => {
      expect(
        document.querySelector('[data-column="done"] [data-row="document-row-open"]'),
      ).toBeTruthy()
    })
    expect(await storedProps(api, 'document-row-open')).toMatchObject({ status: 'done' })
  })

  it('adds a row that already matches the board filter', async () => {
    collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema: { status },
        views: [
          view('board', { filters: [{ property: 'status', operator: 'eq', value: 'open' }] }),
        ],
      },
    ])
    render(<CollectionView documentId="collection-tasks" />)
    fireEvent.click(await screen.findByRole('button', { name: 'New' }))
    await waitFor(() => {
      const created = listDocuments().filter((document) => document.parent === 'collection-tasks')
      expect(created).toHaveLength(1)
      expect(created[0]?.props).toEqual({ status: 'open' })
    })
    const created = listDocuments().find((document) => document.parent === 'collection-tasks')
    const column = document.querySelector('[data-column="open"]')
    expect(column?.querySelector(`[data-row="${created?.id ?? ''}"]`)).toBeTruthy()
  })

  it('shows a filter changed in one pane in the other', async () => {
    collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema: { status },
        views: [view('table')],
      },
      {
        id: 'document-row-open',
        title: 'Open row',
        parent: 'collection-tasks',
        props: { status: 'open' },
      },
      {
        id: 'document-row-done',
        title: 'Done row',
        parent: 'collection-tasks',
        props: { status: 'done' },
      },
    ])
    render(
      <>
        <CollectionView documentId="collection-tasks" />
        <CollectionView documentId="collection-tasks" />
      </>,
    )
    expect(await screen.findAllByRole('button', { name: 'Done row' })).toHaveLength(2)
    const filters = screen.getAllByRole('button', { name: 'Filter' })
    fireEvent.click(filters[0] as HTMLElement)
    fireEvent.click(filters[1] as HTMLElement)
    fireEvent.change(screen.getAllByLabelText('Filter value')[0] as HTMLElement, {
      target: { value: 'open' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Add filter' })[0] as HTMLElement)
    await waitFor(() => {
      expect(screen.getAllByText('Status eq Open')).toHaveLength(2)
      expect(screen.queryByRole('button', { name: 'Done row' })).toBeNull()
    })
  })

  it('opens a row as a document tab', async () => {
    collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema: { status },
        views: [view('list')],
      },
      {
        id: 'document-row-open',
        title: 'Open row',
        parent: 'collection-tasks',
        props: { status: 'open' },
      },
    ])
    render(<CollectionView documentId="collection-tasks" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open row' }))
    const pane = findPaneByRef(getWorkspaceState().tree, 'doc:document-row-open', 'artifact')
    expect(pane?.id).toBe(getWorkspaceState().focusedPaneId)
  })

  it('paints a window of 3000 rows and scrolls inside one frame', async () => {
    const rows: SeedDocument[] = Array.from({ length: 3000 }, (_, index) => ({
      id: `document-row-${index}`,
      title: `Row ${index}`,
      parent: 'collection-tasks',
      position: String(index).padStart(5, '0'),
      props: { status: 'open' },
    }))
    collection([
      {
        id: 'collection-tasks',
        title: 'Tasks',
        kind: 'collection',
        schema: { status },
        views: [view('table')],
      },
      ...rows,
    ])
    render(<CollectionView documentId="collection-tasks" />)
    expect(await screen.findByRole('button', { name: 'Row 0' })).toBeTruthy()
    expect(document.querySelectorAll('[data-row]').length).toBeLessThan(50)
    expect(screen.queryByRole('button', { name: 'Row 2000' })).toBeNull()
    const scroller = screen.getByTestId('collection-scroll')
    let scrollTop = 0
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => scrollTop })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
    scrollTop = 2000 * ROW_HEIGHT
    fireEvent.scroll(scroller)
    expect(screen.getByRole('button', { name: 'Row 2000' })).toBeTruthy()
    const offsets = [1500, 600, 2400, 900, 1800, 300, 1200]
    const durations: number[] = []
    for (const index of offsets) {
      scrollTop = index * ROW_HEIGHT
      const started = performance.now()
      fireEvent.scroll(scroller)
      durations.push(performance.now() - started)
      expect(screen.getByRole('button', { name: `Row ${index}` })).toBeTruthy()
      expect(document.querySelectorAll('[data-row]').length).toBeLessThan(50)
    }
    const sorted = [...durations].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    expect(median).toBeLessThan(50)
  })
})
