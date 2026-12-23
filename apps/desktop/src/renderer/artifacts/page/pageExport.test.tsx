/** @vitest-environment jsdom */
import * as Tooltip from '@radix-ui/react-tooltip'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetCatalog, startCatalog } from '../catalog'
import { setDocumentsApi } from '../client'
import { setDocumentAlert } from '../commands'
import { resetDocumentDocuments } from '../documents'
import { DocumentEditor } from '../DocumentEditor'
import { createDocumentsMemory } from '../memory'
import { DocumentPageMenu } from './DocumentPageMenu'
import { isSaveChord } from './pageExport'

afterEach(() => {
  cleanup()
  setDocumentsApi(null)
  resetCatalog()
  resetDocumentDocuments()
  setDocumentAlert(null)
  delete (window as { classify?: unknown }).classify
})

const page = {
  id: 'document-plan',
  title: 'Field report',
  body: 'The river is high.\n',
  props: { place: 'north', published: true },
}

describe('save chord', () => {
  it('matches Cmd+S and Ctrl+S and ignores a shifted chord', () => {
    expect(
      isSaveChord({ key: 's', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    ).toBe(true)
    expect(
      isSaveChord({ key: 'S', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }),
    ).toBe(true)
    expect(
      isSaveChord({ key: 's', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    ).toBe(false)
  })
})

function renderMenu(node: ReactNode) {
  return render(<Tooltip.Provider>{node}</Tooltip.Provider>)
}

async function openMenu(name: string) {
  const menu = screen.getByRole('button', { name: 'Document menu' })
  await act(async () => {
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
  return screen.findByRole('menuitem', { name })
}

describe('document markdown export', () => {
  it('writes a markdown file with front matter from the document menu', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([page])
    startCatalog(api)
    renderMenu(<DocumentPageMenu documentId="document-plan" />)
    fireEvent.click(await openMenu('Save as Markdown…'))
    await waitFor(() => expect(api.exports).toHaveLength(1))
    const saved = api.exports[0]
    expect(saved?.name).toBe('Field report.md')
    expect(saved?.markdown.startsWith('---\n')).toBe(true)
    expect(saved?.markdown).toContain('place: north')
    expect(saved?.markdown).toContain('published: true')
    expect(saved?.markdown.endsWith('The river is high.\n')).toBe(true)
  })

  it('copies the same markdown', async () => {
    const writeText = vi.fn(async (_text: string) => undefined)
    Object.assign(window, { classify: { clipboard: { writeText, readText: vi.fn() } } })
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([page])
    startCatalog(api)
    renderMenu(<DocumentPageMenu documentId="document-plan" />)
    fireEvent.click(await openMenu('Copy as Markdown'))
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    const markdown = writeText.mock.calls[0]?.[0]
    expect(markdown).toContain('place: north')
    expect(markdown).toContain('The river is high.\n')
    expect(api.exports).toHaveLength(0)
  })

  it('saves from Cmd+S inside the page', async () => {
    const api = createDocumentsMemory()
    setDocumentsApi(api)
    api.seed([page])
    startCatalog(api)
    render(<DocumentEditor documentId="document-plan" />)
    const title = await screen.findByLabelText('Title')
    fireEvent.keyDown(title, { key: 's', metaKey: true })
    await waitFor(() => expect(api.exports).toHaveLength(1))
    expect(api.exports[0]?.name).toBe('Field report.md')
    expect(api.exports[0]?.markdown).toContain('place: north')
  })
})
