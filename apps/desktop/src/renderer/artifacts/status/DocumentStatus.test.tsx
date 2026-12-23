/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { resetCatalog, startCatalog } from '../catalog'
import { setDocumentsApi } from '../client'
import { setDocumentAlert } from '../commands'
import { resetDocumentDocuments } from '../documents'
import { createDocumentsMemory } from '../memory'
import { DocumentStatus } from './DocumentStatus'

afterEach(() => {
  cleanup()
  setDocumentsApi(null)
  resetCatalog()
  resetDocumentDocuments()
  setDocumentAlert(null)
  delete (window as { classify?: unknown }).classify
})

beforeEach(() => {
  Object.assign(window, { classify: { platform: 'darwin' } })
})

function bodyOf(bytes: Uint8Array): string {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  const text = doc.getText('body').toString()
  doc.destroy()
  return text
}

describe('DocumentStatus', () => {
  it('leaves a plain save off the page and keeps the offline line', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([{ id: 'document-plan', title: 'Field report', body: 'River' }])
    api.show({
      id: 'document-plan',
      level: 'server',
      pending: 0,
      offline: false,
      backup: { at: null, documentSeq: 0 },
    })
    startCatalog(api)
    render(<DocumentStatus documentId="document-plan" />)
    await waitFor(() => expect(screen.queryByLabelText('Document status')).toBeNull())
    expect(screen.queryByText('Saved on server')).toBeNull()

    api.show({
      id: 'document-plan',
      level: 'device',
      pending: 2,
      offline: true,
      backup: { at: null, documentSeq: 0 },
    })
    expect(await screen.findByText('Offline, 2 changes waiting')).toBeTruthy()
    expect(screen.queryByText('Saved on this Mac')).toBeNull()
  })

  it('keeps later typing when Undo restores an agent write', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([{ id: 'document-plan', title: 'Field report', body: 'hi world!' }])
    api.show({
      id: 'document-plan',
      level: 'server',
      pending: 0,
      revision: {
        id: 'rev-1',
        author: 'agent',
        created: new Date().toISOString(),
        body: 'hello world',
        after: 'hi world',
      },
    })
    startCatalog(api)
    render(<DocumentStatus documentId="document-plan" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => {
      const bytes = await api.state('document-plan')
      if (bytes === null) throw new Error('missing state')
      expect(bodyOf(bytes)).toBe('hello world!')
    })
  })

  it('offers Restore when the document was trashed on another device', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([{ id: 'document-plan', title: 'Field report', body: 'River' }])
    api.show({ id: 'document-plan', level: 'server', pending: 0, trashedOn: 'Phone' })
    startCatalog(api)
    render(<DocumentStatus documentId="document-plan" />)
    expect(await screen.findByText('Moved to trash on Phone')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(screen.queryByText(/Moved to trash/)).toBeNull())
  })
})
